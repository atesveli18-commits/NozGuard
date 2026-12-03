import {
  Guild,
  GuildMember,
  PermissionsBitField,
  Role
} from "discord.js";
import {
  IVedoChannelPermissionSnapshot,
  IVedoLockdownState,
  VedoDatabase
} from "./VedoDatabase";
import { VedoContainerBuilder, VEDO_THEME_COLORS } from "./VedoContainerBuilder";
import { VedoThemeCard } from "./VedoThemeCard";

export interface IVedoLockdownCallbacks {
  getQuerenciaRoleId: () => string | undefined;
  getLogChannelId: () => string;
}

export interface IVedoLockdownProgress {
  phase: string;
  processed: number;
  total: number;
}

export interface IVedoLockdownResult {
  mode: "kapat" | "ac";
  totalChannels: number;
  updatedChannels: number;
  skippedChannels: number;
  totalMembers: number;
  updatedMembers: number;
  unchangedMembers: number;
  failedMembers: number;
  querenciaRoleId?: string;
  querenciaRoleAssignable: boolean;
  restoredFromSnapshot: boolean;
  persisted: boolean;
  durationMs: number;
}

const DEFAULT_OP_TIMEOUT_MS = 15000;
const FETCH_TIMEOUT_MS = 20000;
const RETRY_DELAY_MS = 500;
const NON_RETRYABLE_DISCORD_CODES = new Set([10003, 10007, 10011, 50001, 50013]);

export class VedoLockdownManager {
  private callbacks: IVedoLockdownCallbacks;
  private states: Map<string, IVedoLockdownState> = new Map();
  private processingGuilds: Set<string> = new Set();

  constructor(callbacks: IVedoLockdownCallbacks) {
    this.callbacks = callbacks;
  }

  public loadState(guildId: string, state?: IVedoLockdownState | null): void {
    if (state) {
      this.states.set(guildId, state);
    } else {
      this.states.delete(guildId);
    }
  }

  public getState(guildId: string): IVedoLockdownState | undefined {
    return this.states.get(guildId);
  }

  public isServerLocked(guildId: string): boolean {
    return Boolean(this.states.get(guildId)?.isLocked);
  }

  public isProcessing(guildId: string): boolean {
    return this.processingGuilds.has(guildId);
  }

  private withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(timeoutMessage));
      }, ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    });
  }

  private isNonRetryableError(error: any): boolean {
    const code = Number(error?.code || 0);
    const status = Number(error?.status || 0);
    if (NON_RETRYABLE_DISCORD_CODES.has(code)) {
      return true;
    }
    return status === 400 || status === 403 || status === 404;
  }

  private async runWithRetry<T>(
    operation: () => Promise<T>,
    maxRetries: number = 1,
    timeoutMs: number = DEFAULT_OP_TIMEOUT_MS
  ): Promise<T> {
    let lastError: any;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await this.withTimeout(operation(), timeoutMs, "Discord API işlem zaman aşımı");
      } catch (error) {
        lastError = error;
        if (attempt >= maxRetries || this.isNonRetryableError(error)) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      }
    }
    throw lastError;
  }

  private async fetchGuildChannels(guild: Guild): Promise<any[]> {
    let collection: any = guild.channels.cache;
    if (typeof guild.channels.fetch === "function") {
      try {
        collection = await this.withTimeout(
          guild.channels.fetch(),
          FETCH_TIMEOUT_MS,
          "Kanallar alınırken zaman aşımı oluştu"
        );
      } catch (error) {
        console.warn("[VedoGuard Lockdown] Kanal listesi fetch edilemedi, önbellek kullanılıyor:", error);
      }
    }

    const list: any[] = collection && typeof collection.values === "function"
      ? Array.from(collection.values())
      : [];

    return list.filter((channel) => {
      if (!channel) {
        return false;
      }
      if (typeof channel.isThread === "function" && channel.isThread()) {
        return false;
      }
      return Boolean(
        "permissionOverwrites" in channel &&
          channel.permissionOverwrites &&
          typeof channel.permissionOverwrites.edit === "function"
      );
    });
  }

  private async fetchGuildMembers(guild: Guild): Promise<GuildMember[]> {
    let collection: any = guild.members.cache;
    if (typeof guild.members.fetch === "function") {
      try {
        collection = await this.withTimeout(
          guild.members.fetch(),
          FETCH_TIMEOUT_MS,
          "Üyeler alınırken zaman aşımı oluştu"
        );
      } catch (error) {
        console.warn("[VedoGuard Lockdown] Üye listesi fetch edilemedi, önbellek kullanılıyor:", error);
      }
    }

    const list: GuildMember[] = collection && typeof collection.values === "function"
      ? Array.from(collection.values())
      : [];

    return list.filter((member) => Boolean(member && !member.user?.bot));
  }

  private getEveryoneViewChannelState(
    channel: any,
    everyoneRoleId: string
  ): "allow" | "deny" | "neutral" {
    const overwrite = channel.permissionOverwrites?.cache?.get(everyoneRoleId);
    if (!overwrite) {
      return "neutral";
    }
    if (overwrite.allow?.has?.(PermissionsBitField.Flags.ViewChannel)) {
      return "allow";
    }
    if (overwrite.deny?.has?.(PermissionsBitField.Flags.ViewChannel)) {
      return "deny";
    }
    return "neutral";
  }

  public async resolveQuerenciaRole(guild: Guild): Promise<Role | null> {
    const preferredRoleId = this.callbacks.getQuerenciaRoleId();
    if (preferredRoleId) {
      let preferred = guild.roles.cache.get(preferredRoleId) || null;
      if (!preferred && typeof guild.roles.fetch === "function") {
        preferred = await guild.roles.fetch(preferredRoleId).catch(() => null);
      }
      if (preferred && preferred.id !== guild.id && !preferred.managed) {
        return preferred;
      }
    }

    const roles: Role[] = Array.from(guild.roles.cache.values());
    const exactMatch = roles.find(
      (role) =>
        role.id !== guild.id &&
        !role.managed &&
        typeof role.name === "string" &&
        role.name.trim().toLowerCase() === "querencia"
    );
    if (exactMatch) {
      return exactMatch;
    }

    const partialMatch = roles.find(
      (role) =>
        role.id !== guild.id &&
        !role.managed &&
        typeof role.name === "string" &&
        role.name.toLowerCase().includes("querencia")
    );
    return partialMatch || null;
  }

  private async processMembers(
    members: GuildMember[],
    phaseLabel: string,
    handler: (member: GuildMember) => Promise<"updated" | "unchanged">,
    onProgress?: (progress: IVedoLockdownProgress) => Promise<void>
  ): Promise<{ updated: number; unchanged: number; failed: number }> {
    let updated = 0;
    let unchanged = 0;
    let failed = 0;
    const total = members.length;

    for (let i = 0; i < total; i++) {
      const member = members[i];
      try {
        const outcome = await handler(member);
        if (outcome === "updated") {
          updated++;
        } else {
          unchanged++;
        }
      } catch (error) {
        failed++;
        console.warn(`[VedoGuard Lockdown] Üye rol işlemi başarısız (${member.id}):`, error);
      }

      if (onProgress && (i === 0 || (i + 1) % 20 === 0 || i + 1 === total)) {
        await onProgress({
          phase: phaseLabel,
          processed: i + 1,
          total
        }).catch(() => {});
      }
    }

    return { updated, unchanged, failed };
  }

  public async lockServer(
    guild: Guild,
    actorId: string,
    onProgress?: (progress: IVedoLockdownProgress) => Promise<void>
  ): Promise<IVedoLockdownResult> {
    if (this.processingGuilds.has(guild.id)) {
      throw new Error("Bu sunucuda zaten devam eden bir aç/kapat işlemi bulunmaktadır.");
    }

    this.processingGuilds.add(guild.id);
    const startedAt = Date.now();

    try {
      const existingState =
        this.states.get(guild.id) || (await VedoDatabase.getLockdownState(guild.id));
      const existingSnapshotMap = new Map<string, IVedoChannelPermissionSnapshot>();
      if (existingState?.isLocked && Array.isArray(existingState.channelSnapshots)) {
        for (const item of existingState.channelSnapshots) {
          existingSnapshotMap.set(item.channelId, item);
        }
      }

      const channels = await this.fetchGuildChannels(guild);
      const snapshots: IVedoChannelPermissionSnapshot[] = [];
      for (const channel of channels) {
        const preserved = existingSnapshotMap.get(channel.id);
        if (preserved) {
          snapshots.push(preserved);
        } else {
          snapshots.push({
            channelId: channel.id,
            viewChannelState: this.getEveryoneViewChannelState(channel, guild.id)
          });
        }
      }

      const nextState: IVedoLockdownState = {
        isLocked: true,
        lockedAt: Date.now(),
        lockedBy: actorId,
        unlockedAt: existingState?.unlockedAt,
        unlockedBy: existingState?.unlockedBy,
        channelSnapshots: snapshots
      };

      this.states.set(guild.id, nextState);
      const persisted = await VedoDatabase.saveLockdownState(guild.id, nextState);

      if (onProgress) {
        await onProgress({
          phase: "Tüm odalar gizleniyor",
          processed: 0,
          total: channels.length
        }).catch(() => {});
      }

      let updatedChannels = 0;
      let skippedChannels = 0;

      for (const channel of channels) {
        if (channel.manageable === false) {
          skippedChannels++;
          continue;
        }
        const currentView = this.getEveryoneViewChannelState(channel, guild.id);
        if (currentView === "deny") {
          updatedChannels++;
          continue;
        }
        try {
          await this.runWithRetry(() =>
            channel.permissionOverwrites.edit(
              guild.id,
              { ViewChannel: false },
              { reason: `VedoGuard /kapat (${actorId})` }
            )
          );
          updatedChannels++;
        } catch (error) {
          skippedChannels++;
          console.warn(`[VedoGuard Lockdown] Oda gizlenemedi (${channel.id}):`, error);
        }
      }

      const members = await this.fetchGuildMembers(guild);
      const memberStats = await this.processMembers(
        members,
        "Üyelerin rolleri alınıyor",
        async (member) => {
          const removableRoles = member.roles.cache.filter(
            (role) => role.id !== guild.id && !role.managed && role.editable
          );
          if (removableRoles.size === 0) {
            return "unchanged";
          }
          await this.runWithRetry(() =>
            member.roles.remove(removableRoles, `VedoGuard /kapat (${actorId})`)
          );
          return "updated";
        },
        onProgress
      );

      await VedoDatabase.logAction(
        actorId,
        "serverLockdown",
        guild.id,
        undefined,
        `Odalar: ${updatedChannels}/${channels.length}, Roller alınan üye: ${memberStats.updated}/${members.length}`
      ).catch(() => {});

      const result: IVedoLockdownResult = {
        mode: "kapat",
        totalChannels: channels.length,
        updatedChannels,
        skippedChannels,
        totalMembers: members.length,
        updatedMembers: memberStats.updated,
        unchangedMembers: memberStats.unchanged,
        failedMembers: memberStats.failed,
        querenciaRoleAssignable: true,
        restoredFromSnapshot: false,
        persisted,
        durationMs: Date.now() - startedAt
      };

      await this.sendAuditLog(guild, actorId, result).catch(() => {});
      return result;
    } finally {
      this.processingGuilds.delete(guild.id);
    }
  }

  public async unlockServer(
    guild: Guild,
    actorId: string,
    onProgress?: (progress: IVedoLockdownProgress) => Promise<void>
  ): Promise<IVedoLockdownResult> {
    if (this.processingGuilds.has(guild.id)) {
      throw new Error("Bu sunucuda zaten devam eden bir aç/kapat işlemi bulunmaktadır.");
    }

    this.processingGuilds.add(guild.id);
    const startedAt = Date.now();

    try {
      const savedState =
        this.states.get(guild.id) || (await VedoDatabase.getLockdownState(guild.id));
      const hasSnapshot = Boolean(
        savedState &&
          Array.isArray(savedState.channelSnapshots) &&
          savedState.channelSnapshots.length > 0
      );
      const snapshotMap = new Map<string, "allow" | "deny" | "neutral">();
      if (hasSnapshot && savedState) {
        for (const item of savedState.channelSnapshots) {
          snapshotMap.set(item.channelId, item.viewChannelState);
        }
      }

      const channels = await this.fetchGuildChannels(guild);
      const everyoneHasGlobalView = guild.roles.everyone?.permissions?.has?.(
        PermissionsBitField.Flags.ViewChannel
      );
      const defaultOpenValue = everyoneHasGlobalView === false ? true : null;

      if (onProgress) {
        await onProgress({
          phase: "Tüm odalar açılıyor",
          processed: 0,
          total: channels.length
        }).catch(() => {});
      }

      let updatedChannels = 0;
      let skippedChannels = 0;

      for (const channel of channels) {
        if (channel.manageable === false) {
          skippedChannels++;
          continue;
        }

        const currentView = this.getEveryoneViewChannelState(channel, guild.id);

        if (hasSnapshot) {
          const targetState = snapshotMap.get(channel.id);
          if (!targetState) {
            skippedChannels++;
            continue;
          }
          if (currentView === targetState) {
            updatedChannels++;
            continue;
          }
          const targetValue =
            targetState === "allow" ? true : targetState === "deny" ? false : null;
          try {
            await this.runWithRetry(() =>
              channel.permissionOverwrites.edit(
                guild.id,
                { ViewChannel: targetValue },
                { reason: `VedoGuard /aç (${actorId})` }
              )
            );
            updatedChannels++;
          } catch (error) {
            skippedChannels++;
            console.warn(`[VedoGuard Lockdown] Oda açılamadı (${channel.id}):`, error);
          }
          continue;
        }

        const needsOpen =
          currentView === "deny" ||
          (everyoneHasGlobalView === false && currentView === "neutral");
        if (!needsOpen) {
          updatedChannels++;
          continue;
        }

        try {
          await this.runWithRetry(() =>
            channel.permissionOverwrites.edit(
              guild.id,
              { ViewChannel: defaultOpenValue },
              { reason: `VedoGuard /aç (${actorId})` }
            )
          );
          updatedChannels++;
        } catch (error) {
          skippedChannels++;
          console.warn(`[VedoGuard Lockdown] Oda açılamadı (${channel.id}):`, error);
        }
      }

      const querenciaRole = await this.resolveQuerenciaRole(guild);
      const querenciaRoleAssignable = Boolean(querenciaRole && querenciaRole.editable);
      const members = await this.fetchGuildMembers(guild);

      let memberStats = {
        updated: 0,
        unchanged: 0,
        failed: querenciaRoleAssignable ? 0 : members.length
      };

      if (querenciaRole && querenciaRole.editable) {
        memberStats = await this.processMembers(
          members,
          "Herkese Querencia rolü veriliyor",
          async (member) => {
            if (member.roles.cache.has(querenciaRole.id)) {
              return "unchanged";
            }
            await this.runWithRetry(() =>
              member.roles.add(querenciaRole, `VedoGuard /aç (${actorId})`)
            );
            return "updated";
          },
          onProgress
        );
      }

      const nextState: IVedoLockdownState = {
        isLocked: false,
        lockedAt: savedState?.lockedAt,
        lockedBy: savedState?.lockedBy,
        unlockedAt: Date.now(),
        unlockedBy: actorId,
        channelSnapshots: []
      };

      this.states.set(guild.id, nextState);
      const persisted = await VedoDatabase.saveLockdownState(guild.id, nextState);

      await VedoDatabase.logAction(
        actorId,
        "serverUnlock",
        guild.id,
        querenciaRole?.id,
        `Odalar: ${updatedChannels}/${channels.length}, Querencia verilen üye: ${memberStats.updated}/${members.length}`
      ).catch(() => {});

      const result: IVedoLockdownResult = {
        mode: "ac",
        totalChannels: channels.length,
        updatedChannels,
        skippedChannels,
        totalMembers: members.length,
        updatedMembers: memberStats.updated,
        unchangedMembers: memberStats.unchanged,
        failedMembers: memberStats.failed,
        querenciaRoleId: querenciaRole?.id,
        querenciaRoleAssignable,
        restoredFromSnapshot: hasSnapshot,
        persisted,
        durationMs: Date.now() - startedAt
      };

      await this.sendAuditLog(guild, actorId, result).catch(() => {});
      return result;
    } finally {
      this.processingGuilds.delete(guild.id);
    }
  }

  public async buildResultContainer(
    guild: Guild | null,
    actorId: string,
    result: IVedoLockdownResult
  ): Promise<VedoContainerBuilder> {
    const isClose = result.mode === "kapat";
    const durationSec = (result.durationMs / 1000).toFixed(1);

    let cardBuffer: Buffer | null = null;
    try {
      cardBuffer = await VedoThemeCard.generate({
        title: isClose ? "SUNUCU KİLİTLENDİ (/KAPAT)" : "SUNUCU AÇILDI (/AÇ)",
        greeting: isClose ? "Acil Durum Kapatma," : "Sunucu Yeniden Açıldı,",
        subtitle: isClose
          ? "Tüm odalar gizlendi ve sunucu genelindeki üye rolleri temizlendi."
          : "Odalar eski görünürlüğüne döndürüldü ve üyelere Querencia rolü tanımlandı.",
        accentColor: isClose ? "#EF4444" : "#22C55E",
        watermark: "QUERENCIA",
        iconUrl: guild?.iconURL({ extension: "png", size: 128 }) || undefined,
        columns: 2,
        items: [
          {
            icon: isClose ? "lock" : "check",
            title: isClose ? "Gizlenen Odalar" : "Açılan Odalar",
            description: `${result.updatedChannels} / ${result.totalChannels} kanal`,
            accent: isClose ? "#EF4444" : "#22C55E"
          },
          {
            icon: "user",
            title: isClose ? "Rolü Alınan Üyeler" : "Querencia Verilenler",
            description: `${result.updatedMembers} / ${result.totalMembers} üye`
          },
          {
            icon: "clock",
            title: "İşlem Süresi",
            description: `${durationSec} saniye`
          },
          {
            icon: "shield",
            title: "Yetkili Sahip",
            description: actorId
          }
        ]
      });
    } catch {}

    const container = new VedoContainerBuilder().setAccentColor(
      isClose ? VEDO_THEME_COLORS.danger : VEDO_THEME_COLORS.success
    );

    if (cardBuffer) {
      container.setImageBuffer(cardBuffer, `vedo-lockdown-${result.mode}.png`);
    }

    const roleLine = isClose
      ? `› **Rol Alınan Üye:** \`${result.updatedMembers}\` • **Zaten Rolsüz:** \`${result.unchangedMembers}\` • **Atlanan/Hata:** \`${result.failedMembers}\``
      : result.querenciaRoleAssignable && result.querenciaRoleId
        ? `› **Dağıtılan Rol:** <@&${result.querenciaRoleId}> • **Verilen:** \`${result.updatedMembers}\` • **Zaten Sahip:** \`${result.unchangedMembers}\` • **Hata:** \`${result.failedMembers}\``
        : `› **Rol Uyarısı:** \`@querencia rolü bulunamadı veya botun rolü bu rolden düşük!\``;

    const persistLine = isClose
      ? result.persisted
        ? "`Oda izin yedeği kaydedildi`"
        : "`Bellek yedeği aktif (DB bağlantısı yok)`"
      : result.restoredFromSnapshot
        ? "`/kapat öncesi izin yedeğine döndürüldü`"
        : "`Genel görünürlük açıldı`";

    return container
      .addTextDisplay(
        `### ${isClose ? "Sunucu Kapatma Tamamlandı" : "Sunucu Açma Tamamlandı"}\n` +
        `› **İşlemi Yapan:** <@${actorId}>\n` +
        `› **Odalar:** \`${result.updatedChannels}/${result.totalChannels}\` • **Atlanan Oda:** \`${result.skippedChannels}\`\n` +
        `${roleLine}\n` +
        `› **Kayıt Durumu:** ${persistLine} • **Süre:** \`${durationSec} sn\``
      )
      .addSeparator(true, 1)
      .setFooter("Made by Noz");
  }

  private async sendAuditLog(
    guild: Guild,
    actorId: string,
    result: IVedoLockdownResult
  ): Promise<void> {
    const logChannelId = this.callbacks.getLogChannelId();
    if (!logChannelId) {
      return;
    }

    let logChannel: any = guild.channels.cache.get(logChannelId) || null;
    if (!logChannel && typeof guild.channels.fetch === "function") {
      logChannel = await guild.channels.fetch(logChannelId).catch(() => null);
    }
    if (!logChannel || typeof logChannel.send !== "function") {
      return;
    }

    const logContainer = await this.buildResultContainer(guild, actorId, result);
    await logChannel.send(logContainer.toReply());
  }
}
