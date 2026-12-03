import {
  AuditLogEvent,
  Guild,
  GuildMember,
  Routes,
  TextChannel
} from "discord.js";
import { VedoContainerBuilder, VEDO_THEME_COLORS } from "./VedoContainerBuilder";
import { VedoDatabase } from "./VedoDatabase";
import { VedoThemeCard } from "./VedoThemeCard";

export interface IVedoCriticalGuardCallbacks {
  isBotOwner: (userId: string) => boolean;
  isWhitelistedUser: (userId: string) => boolean;
  revokeWhitelistUser: (userId: string) => Promise<boolean>;
  getLogChannelId: () => string;
  getFallbackRoleId: () => string | undefined;
}

const AUDIT_DEDUP_WINDOW_MS = 60000;
const AUDIT_MATCH_WINDOW_MS = 15000;

export class VedoCriticalGuard {
  private callbacks: IVedoCriticalGuardCallbacks;
  private processedAuditIds: Map<string, number> = new Map();
  private protectedVanityCodes: Map<string, string> = new Map();

  constructor(callbacks: IVedoCriticalGuardCallbacks) {
    this.callbacks = callbacks;
  }

  public isCriticalExempt(guild: Guild, executorId: string): boolean {
    if (!executorId) {
      return false;
    }
    if (executorId === guild.ownerId) {
      return true;
    }
    if (executorId === guild.client.user?.id) {
      return true;
    }
    if (this.callbacks.isBotOwner(executorId)) {
      return true;
    }
    return false;
  }

  public syncGuildSnapshot(guild: Guild): void {
    if (guild.vanityURLCode) {
      this.protectedVanityCodes.set(guild.id, guild.vanityURLCode);
    }
  }

  public getProtectedVanityCode(guildId: string): string | undefined {
    return this.protectedVanityCodes.get(guildId);
  }

  private markAuditProcessed(auditId?: string): boolean {
    const now = Date.now();
    for (const [id, ts] of this.processedAuditIds.entries()) {
      if (now - ts > AUDIT_DEDUP_WINDOW_MS) {
        this.processedAuditIds.delete(id);
      }
    }
    if (!auditId) {
      return true;
    }
    if (this.processedAuditIds.has(auditId)) {
      return false;
    }
    this.processedAuditIds.set(auditId, now);
    return true;
  }

  private findFreshAuditEntry(entries: any, predicate?: (entry: any) => boolean): any | null {
    if (!entries) {
      return null;
    }
    const now = Date.now();
    const list: any[] = typeof entries.values === "function" ? Array.from(entries.values()) : [];
    for (const entry of list) {
      if (!entry || !entry.executor) {
        continue;
      }
      if (entry.id && this.processedAuditIds.has(entry.id)) {
        continue;
      }
      if (typeof entry.createdTimestamp === "number" && now - entry.createdTimestamp > AUDIT_MATCH_WINDOW_MS) {
        continue;
      }
      if (predicate && !predicate(entry)) {
        continue;
      }
      return entry;
    }
    return null;
  }

  public async handleGuildUpdate(oldGuild: Guild, newGuild: Guild): Promise<boolean> {
    const prevVanity = oldGuild.vanityURLCode || this.protectedVanityCodes.get(newGuild.id) || null;
    const nextVanity = newGuild.vanityURLCode || null;

    const vanityChanged = prevVanity !== null && prevVanity !== nextVanity;
    const nameChanged = oldGuild.name !== newGuild.name;
    const iconChanged = oldGuild.icon !== newGuild.icon;
    const bannerChanged = oldGuild.banner !== newGuild.banner;

    if (!vanityChanged && !nameChanged && !iconChanged && !bannerChanged) {
      this.syncGuildSnapshot(newGuild);
      return false;
    }

    const fetchedLogs = await newGuild
      .fetchAuditLogs({ limit: 5, type: AuditLogEvent.GuildUpdate })
      .catch(() => null);
    const entry = this.findFreshAuditEntry(fetchedLogs?.entries);
    if (!entry || !entry.executor) {
      return false;
    }

    const executorId = entry.executor.id;
    if (this.isCriticalExempt(newGuild, executorId)) {
      if (nextVanity) {
        this.protectedVanityCodes.set(newGuild.id, nextVanity);
      } else if (vanityChanged) {
        this.protectedVanityCodes.delete(newGuild.id);
      }
      return false;
    }

    if (!this.markAuditProcessed(entry.id)) {
      return false;
    }

    const changedLabels: string[] = [];
    const revertResults: string[] = [];

    if (vanityChanged && prevVanity) {
      changedLabels.push("Özel URL (Vanity URL)");
      try {
        await newGuild.client.rest.patch(Routes.guildVanityUrl(newGuild.id), {
          body: { code: prevVanity }
        });
        revertResults.push(`URL (${prevVanity}) geri alındı`);
      } catch {
        revertResults.push(`URL (${prevVanity}) geri alınamadı`);
      }
    }

    if (nameChanged) {
      changedLabels.push("Sunucu Adı");
      try {
        await newGuild.setName(oldGuild.name, "VedoGuard: Yetkisiz sunucu adı değişikliği geri alındı");
        revertResults.push("Ad geri alındı");
      } catch {
        revertResults.push("Ad geri alınamadı");
      }
    }

    if (iconChanged) {
      changedLabels.push("Sunucu İkonu");
      try {
        const oldIconUrl =
          oldGuild.icon && typeof oldGuild.iconURL === "function"
            ? oldGuild.iconURL({
                extension: oldGuild.icon.startsWith("a_") ? "gif" : "png",
                size: 1024
              })
            : null;
        await newGuild.setIcon(oldIconUrl, "VedoGuard: Yetkisiz sunucu ikonu değişikliği geri alındı");
        revertResults.push("İkon geri alındı");
      } catch {
        revertResults.push("İkon geri alınamadı");
      }
    }

    if (bannerChanged) {
      changedLabels.push("Sunucu Banner'ı");
      try {
        const oldBannerUrl =
          oldGuild.banner && typeof oldGuild.bannerURL === "function"
            ? oldGuild.bannerURL({
                extension: oldGuild.banner.startsWith("a_") ? "gif" : "png",
                size: 1024
              })
            : null;
        await newGuild.setBanner(oldBannerUrl, "VedoGuard: Yetkisiz sunucu banner değişikliği geri alındı");
        revertResults.push("Banner geri alındı");
      } catch {
        revertResults.push("Banner geri alınamadı");
      }
    }

    const actionLabel = changedLabels.join(", ") + " Değişikliği";
    const violationKey = vanityChanged ? "critical_vanity_url" : "critical_guild_update";
    const revertSummary = revertResults.join(" • ");

    await this.enforceCriticalViolation(
      newGuild,
      executorId,
      actionLabel,
      violationKey,
      revertSummary,
      newGuild.id
    );
    return true;
  }

  public async handleBotAdd(member: GuildMember): Promise<boolean> {
    if (!member.user?.bot) {
      return false;
    }

    const guild = member.guild;
    const fetchedLogs = await guild
      .fetchAuditLogs({ limit: 5, type: AuditLogEvent.BotAdd })
      .catch(() => null);

    const entry = this.findFreshAuditEntry(
      fetchedLogs?.entries,
      (e) => e.target?.id === member.id || e.targetId === member.id
    );
    if (!entry || !entry.executor) {
      return false;
    }

    const executorId = entry.executor.id;
    if (this.isCriticalExempt(guild, executorId)) {
      return false;
    }

    if (!this.markAuditProcessed(entry.id)) {
      return false;
    }

    let revertSummary = "Bot atılamadı";
    try {
      await member.kick("VedoGuard: Yetkisiz bot ekleme engellendi");
      revertSummary = `Bot (${member.user.tag || member.id}) sunucudan atıldı`;
    } catch {
      revertSummary = `Bot (${member.user.tag || member.id}) atılamadı (Yetki/Hiyerarşi)`;
    }

    await this.enforceCriticalViolation(
      guild,
      executorId,
      "Yetkisiz Bot Ekleme",
      "critical_bot_add",
      revertSummary,
      member.id
    );
    return true;
  }

  public async handleWebhooksUpdate(channel: any): Promise<boolean> {
    const guild: Guild | undefined = channel?.guild;
    if (!guild) {
      return false;
    }

    const fetchedLogs = await guild
      .fetchAuditLogs({ limit: 5, type: AuditLogEvent.WebhookCreate })
      .catch(() => null);

    const entry = this.findFreshAuditEntry(fetchedLogs?.entries, (e) => {
      if (e.target && typeof e.target === "object" && "channelId" in e.target && e.target.channelId) {
        return e.target.channelId === channel.id;
      }
      return true;
    });

    if (!entry || !entry.executor) {
      return false;
    }

    const executorId = entry.executor.id;
    if (this.isCriticalExempt(guild, executorId)) {
      return false;
    }

    if (!this.markAuditProcessed(entry.id)) {
      return false;
    }

    const targetWebhookId: string | undefined = entry.targetId || entry.target?.id;
    let revertSummary = "Webhook bulunamadı";

    try {
      let targetWebhook: any = null;
      if (typeof channel.fetchWebhooks === "function") {
        const channelWebhooks = await channel.fetchWebhooks().catch(() => null);
        if (channelWebhooks) {
          targetWebhook = targetWebhookId
            ? channelWebhooks.get?.(targetWebhookId) ||
              channelWebhooks.find?.((w: any) => w.id === targetWebhookId)
            : channelWebhooks.first?.();
        }
      }
      if (!targetWebhook && targetWebhookId && typeof guild.fetchWebhooks === "function") {
        const guildWebhooks = await guild.fetchWebhooks().catch(() => null);
        if (guildWebhooks) {
          targetWebhook =
            guildWebhooks.get?.(targetWebhookId) ||
            guildWebhooks.find?.((w: any) => w.id === targetWebhookId);
        }
      }

      if (targetWebhook && typeof targetWebhook.delete === "function") {
        await targetWebhook.delete("VedoGuard: Yetkisiz webhook oluşturma engellendi");
        revertSummary = `Webhook (${targetWebhook.name || targetWebhookId || "Yeni"}) silindi`;
      } else {
        revertSummary = "Webhook silinemedi (Bulunamadı)";
      }
    } catch {
      revertSummary = "Webhook silinemedi (Yetki eksik)";
    }

    await this.enforceCriticalViolation(
      guild,
      executorId,
      "Yetkisiz Webhook Oluşturma",
      "critical_webhook_create",
      revertSummary,
      targetWebhookId || channel.id
    );
    return true;
  }

  public async enforceCriticalViolation(
    guild: Guild,
    executorId: string,
    actionLabel: string,
    violationKey: string,
    revertSummary: string,
    targetId?: string
  ): Promise<void> {
    const wasWhitelisted = this.callbacks.isWhitelistedUser(executorId);
    const whitelistRevoked = wasWhitelisted
      ? await this.callbacks.revokeWhitelistUser(executorId)
      : false;

    let executorMember: GuildMember | null = null;
    if (guild.members && typeof guild.members.fetch === "function") {
      executorMember = await guild.members.fetch(executorId).catch(() => null);
    }
    if (!executorMember && guild.members?.cache) {
      executorMember = guild.members.cache.get(executorId) || null;
    }

    const fallbackRoleId = this.callbacks.getFallbackRoleId();
    let rolesStripped = false;
    let fallbackAssigned = false;

    if (executorMember) {
      const manageableRoles = executorMember.roles.cache.filter(
        (role) => role.id !== guild.id && role.id !== fallbackRoleId && role.editable
      );
      try {
        if (manageableRoles.size > 0) {
          await executorMember.roles.remove(
            manageableRoles,
            `VedoGuard Kritik Koruma: ${actionLabel}`
          );
          rolesStripped = true;
        }
      } catch {}

      try {
        if (fallbackRoleId) {
          const fallbackRole = guild.roles.cache.get(fallbackRoleId);
          if (fallbackRole && fallbackRole.editable) {
            if (!executorMember.roles.cache.has(fallbackRoleId)) {
              await executorMember.roles.add(
                fallbackRole,
                "VedoGuard Kritik Koruma: Yetkiler sıfırlandı, üye rolü atandı"
              );
            }
            fallbackAssigned = true;
          }
        }
      } catch {}
    }

    const sanctionParts: string[] = [];
    if (whitelistRevoked) {
      sanctionParts.push("Whitelist silindi");
    }
    sanctionParts.push(rolesStripped ? "Yetkili rolleri alındı" : "Roller sıfırlandı");
    if (fallbackAssigned) {
      sanctionParts.push("Üye rolü verildi");
    }
    const sanctionSummary = sanctionParts.join(" • ");

    await VedoDatabase.logAction(
      executorId,
      violationKey,
      guild.id,
      targetId,
      `${actionLabel} | ${revertSummary} | ${sanctionSummary}`
    );

    await this.sendCriticalLog(
      guild,
      executorId,
      executorMember?.user?.tag || executorId,
      actionLabel,
      revertSummary,
      sanctionSummary,
      fallbackAssigned ? fallbackRoleId : undefined
    );
  }

  private async sendCriticalLog(
    guild: Guild,
    executorId: string,
    executorTag: string,
    actionLabel: string,
    revertSummary: string,
    sanctionSummary: string,
    fallbackRoleId?: string
  ): Promise<void> {
    const logChannelId = this.callbacks.getLogChannelId();
    if (!logChannelId) {
      return;
    }

    let channel: any = guild.channels?.cache?.get(logChannelId) || null;
    if (!channel && guild.channels && typeof guild.channels.fetch === "function") {
      channel = await guild.channels.fetch(logChannelId).catch(() => null);
    }
    if (!channel || typeof channel.send !== "function") {
      return;
    }

    let cardBuffer: Buffer | null = null;
    try {
      cardBuffer = await VedoThemeCard.generate({
        title: "KRİTİK SUNUCU KORUMASI",
        greeting: "Whitelist Koruması Devrede,",
        subtitle: "Kritik sunucu ayarına yetkisiz müdahale tespit edildi, işlem geri alındı ve yetkiler sıfırlandı.",
        accentColor: "#EF4444",
        watermark: "QUERENCIA",
        iconUrl: guild.iconURL({ extension: "png", size: 128 }) || undefined,
        columns: 2,
        items: [
          {
            icon: "alert",
            title: "Kritik İhlal",
            description: actionLabel,
            accent: "#EF4444"
          },
          {
            icon: "user",
            title: "Müdahale Eden",
            description: `${executorTag} (${executorId})`
          },
          {
            icon: "refresh",
            title: "Geri Alma Durumu",
            description: revertSummary,
            accent: "#F59E0B"
          },
          {
            icon: "lock",
            title: "Uygulanan Yaptırım",
            description: sanctionSummary,
            accent: "#EF4444"
          }
        ]
      });
    } catch {}

    const fallbackSuffix = fallbackRoleId ? `  •  **Atanan Rol:** <@&${fallbackRoleId}>` : "";
    const container = new VedoContainerBuilder().setAccentColor(VEDO_THEME_COLORS.danger);
    if (cardBuffer) {
      container.setImageBuffer(cardBuffer, "vedo-kritik-koruma.png");
    }

    container
      .addTextDisplay(
        `### Kritik Koruma Müdahalesi\n` +
        `› **İhlal:** \`${actionLabel}\`  •  **Yapan:** <@${executorId}>${fallbackSuffix}\n` +
        `› **Geri Alma:** \`${revertSummary}\`  •  **Yaptırım:** \`${sanctionSummary}\`\n` +
        `› **Zaman:** <t:${Math.floor(Date.now() / 1000)}:R>`
      )
      .addSeparator(true, 1)
      .setFooter("Made by Noz");

    await (channel as TextChannel).send(container.toReply()).catch(() => {});
  }
}
