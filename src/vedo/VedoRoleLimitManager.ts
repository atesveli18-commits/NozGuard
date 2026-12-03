import crypto from "crypto";
import {
  ActionRowBuilder,
  ButtonInteraction,
  ChatInputCommandInteraction,
  Client,
  Guild,
  GuildMember,
  ModalBuilder,
  ModalSubmitInteraction,
  PermissionsBitField,
  Role,
  TextChannel,
  TextInputBuilder,
  TextInputStyle
} from "discord.js";
import { IVedoRoleGuardLimit } from "./VedoAuditGuard";
import { VedoContainerBuilder, VEDO_THEME_COLORS } from "./VedoContainerBuilder";
import { VedoDatabase } from "./VedoDatabase";
import { VedoThemeCard } from "./VedoThemeCard";

export interface IVedoRoleLimitDraft {
  ban: number;
  timeout: number;
  channelDelete: number;
  roleDelete: number;
  windowSec: number;
}

export interface IVedoRoleLimitCallbacks {
  getDefaultLimits: () => IVedoRoleLimitDraft;
  getRoleLimit: (roleId: string) => IVedoRoleGuardLimit | undefined;
  saveRoleLimit: (roleId: string, limit: IVedoRoleGuardLimit) => Promise<boolean>;
  getLogChannelId: () => string;
  isWhitelisted?: (member: GuildMember) => boolean;
  isBotOwner?: (userId: string) => boolean;
}

export interface IVedoRoleLimitSession {
  sessionId: string;
  guildId: string;
  actorId: string;
  targetUserId: string;
  roleId: string;
  roleName: string;
  targetTag: string;
  hasExistingRoleLimit: boolean;
  draft: IVedoRoleLimitDraft;
  expiresAt: number;
  status: "pending" | "completed" | "cancelled" | "expired";
  timer: ReturnType<typeof setTimeout>;
  editPanel?: (payload: any) => Promise<any>;
}

const SESSION_TIMEOUT_MS = 300000;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;
const MIN_WINDOW_SEC = 5;
const MAX_WINDOW_SEC = 86400;

export class VedoRoleLimitManager {
  private client: Client;
  private callbacks: IVedoRoleLimitCallbacks;
  private sessions: Map<string, IVedoRoleLimitSession> = new Map();

  constructor(client: Client, callbacks: IVedoRoleLimitCallbacks) {
    this.client = client;
    this.callbacks = callbacks;
  }

  public getSession(sessionId: string): IVedoRoleLimitSession | undefined {
    return this.sessions.get(sessionId);
  }

  public clearAllSessions(): void {
    for (const session of this.sessions.values()) {
      clearTimeout(session.timer);
    }
    this.sessions.clear();
  }

  public static parseModalValues(input: {
    ban: string;
    timeout: string;
    channelDelete: string;
    roleDelete: string;
    windowSec: string;
  }): { ok: true; draft: IVedoRoleLimitDraft } | { ok: false; error: string } {
    const parseIntRange = (
      raw: string,
      label: string,
      min: number,
      max: number
    ): { ok: true; value: number } | { ok: false; error: string } => {
      const trimmed = raw.trim();
      if (!/^\d+$/.test(trimmed)) {
        return { ok: false, error: `${label} alanı yalnızca pozitif tam sayı içermelidir.` };
      }
      const num = Number(trimmed);
      if (!Number.isSafeInteger(num) || num < min || num > max) {
        return { ok: false, error: `${label} değeri ${min} ile ${max} arasında olmalıdır.` };
      }
      return { ok: true, value: num };
    };

    const ban = parseIntRange(input.ban, "Ban Limiti", MIN_LIMIT, MAX_LIMIT);
    if (!ban.ok) return ban;

    const timeout = parseIntRange(input.timeout, "Timeout Limiti", MIN_LIMIT, MAX_LIMIT);
    if (!timeout.ok) return timeout;

    const channelDelete = parseIntRange(input.channelDelete, "Kanal Silme Limiti", MIN_LIMIT, MAX_LIMIT);
    if (!channelDelete.ok) return channelDelete;

    const roleDelete = parseIntRange(input.roleDelete, "Rol Silme Limiti", MIN_LIMIT, MAX_LIMIT);
    if (!roleDelete.ok) return roleDelete;

    const windowSec = parseIntRange(input.windowSec, "Süre Penceresi (Saniye)", MIN_WINDOW_SEC, MAX_WINDOW_SEC);
    if (!windowSec.ok) return windowSec;

    return {
      ok: true,
      draft: {
        ban: ban.value,
        timeout: timeout.value,
        channelDelete: channelDelete.value,
        roleDelete: roleDelete.value,
        windowSec: windowSec.value
      }
    };
  }

  public static draftToRoleGuardLimit(
    draft: IVedoRoleLimitDraft,
    actorId: string
  ): IVedoRoleGuardLimit {
    const windowMs = draft.windowSec * 1000;
    return {
      ban: { limit: draft.ban, windowMs },
      timeout: { limit: draft.timeout, windowMs },
      channelDelete: { limit: draft.channelDelete, windowMs },
      roleDelete: { limit: draft.roleDelete, windowMs },
      updatedAt: Date.now(),
      updatedBy: actorId
    };
  }

  public static roleGuardLimitToDraft(limit: IVedoRoleGuardLimit): IVedoRoleLimitDraft {
    const windowSec = Math.max(
      MIN_WINDOW_SEC,
      Math.round((limit.ban?.windowMs || 10000) / 1000)
    );
    return {
      ban: limit.ban.limit,
      timeout: limit.timeout.limit,
      channelDelete: limit.channelDelete.limit,
      roleDelete: limit.roleDelete.limit,
      windowSec
    };
  }

  public async validateAssignment(
    guild: Guild,
    actorId: string,
    roleId: string,
    targetUserId: string
  ): Promise<
    | { ok: true; actorMember: GuildMember; targetMember: GuildMember; role: Role }
    | { ok: false; reason: string }
  > {
    let actorMember: GuildMember | null = null;
    if (guild.members && typeof guild.members.fetch === "function") {
      actorMember = await guild.members.fetch(actorId).catch(() => null);
    }
    if (!actorMember && guild.members?.cache) {
      actorMember = guild.members.cache.get(actorId) || null;
    }

    if (!actorMember) {
      return { ok: false, reason: "İşlemi yapan yetkili sunucu üyesi olarak doğrulanamadı." };
    }

    const isOwner = actorId === guild.ownerId;
    const isBotOwner = this.callbacks.isBotOwner ? this.callbacks.isBotOwner(actorId) : false;
    const isAdmin = actorMember.permissions?.has(PermissionsBitField.Flags.Administrator) ?? false;
    const isWhitelisted = this.callbacks.isWhitelisted ? this.callbacks.isWhitelisted(actorMember) : false;

    if (!isOwner && !isBotOwner && !isAdmin && !isWhitelisted) {
      return {
        ok: false,
        reason: "Bu komutu kullanabilmek için Yönetici (Administrator) veya Whitelist yetkisine sahip olmalısınız."
      };
    }

    let role: Role | null = guild.roles?.cache?.get(roleId) || null;
    if (!role && guild.roles && typeof guild.roles.fetch === "function") {
      role = await guild.roles.fetch(roleId).catch(() => null);
    }

    if (!role || role.id === guild.id || role.managed) {
      return {
        ok: false,
        reason: "@everyone veya bot/entegrasyon (managed) rolleri bu komut ile verilemez."
      };
    }

    let botMember: GuildMember | null = guild.members?.me || null;
    if (!botMember && guild.members && typeof guild.members.fetchMe === "function") {
      botMember = await guild.members.fetchMe().catch(() => null);
    }

    if (!botMember || !botMember.permissions?.has(PermissionsBitField.Flags.ManageRoles)) {
      return {
        ok: false,
        reason: "Botun sunucuda 'Rolleri Yönet' yetkisi bulunmuyor."
      };
    }

    if (!role.editable) {
      return {
        ok: false,
        reason: "Botun rol hiyerarşisi bu rolü vermek için yeterli değil. Botun rolünü yukarı taşıyın."
      };
    }

    if (!isOwner && !isBotOwner) {
      const highestRole = actorMember.roles?.highest;
      if (!highestRole) {
        return {
          ok: false,
          reason: "Rol hiyerarşiniz doğrulanamadığı için bu rolü veremezsiniz."
        };
      }
      const isHigher =
        typeof highestRole.comparePositionTo === "function"
          ? highestRole.comparePositionTo(role) > 0
          : (highestRole.position ?? 0) > (role.position ?? 0);
      if (!isHigher) {
        return {
          ok: false,
          reason: "Seçtiğiniz rol, kendi en yüksek rolünüzle eşit veya daha yüksek pozisyonda."
        };
      }

      const criticalPerms = [
        PermissionsBitField.Flags.Administrator,
        PermissionsBitField.Flags.ManageGuild,
        PermissionsBitField.Flags.ManageWebhooks
      ];
      if (role.permissions && typeof role.permissions.has === "function") {
        const actorLacksCritical = criticalPerms.some(
          (perm) => role.permissions.has(perm) && !isAdmin && !actorMember.permissions?.has(perm)
        );
        if (actorLacksCritical) {
          return {
            ok: false,
            reason:
              "Yönetici, Sunucuyu Yönet veya Webhook Yönet yetkisi içeren kritik roller yalnızca Sunucu Sahibi / Bot Sahibi veya aynı yetkiye sahip üst yöneticiler tarafından verilebilir."
          };
        }
      }
    }

    let targetMember: GuildMember | null = null;
    if (guild.members && typeof guild.members.fetch === "function") {
      targetMember = await guild.members.fetch(targetUserId).catch(() => null);
    }
    if (!targetMember && guild.members?.cache) {
      targetMember = guild.members.cache.get(targetUserId) || null;
    }

    if (!targetMember) {
      return {
        ok: false,
        reason: "Seçilen kullanıcı bu sunucuda bulunamadı."
      };
    }

    return { ok: true, actorMember, targetMember, role };
  }

  public async buildPanelContainer(
    guild: Guild | null,
    session: IVedoRoleLimitSession,
    extraNote?: string
  ): Promise<VedoContainerBuilder> {
    const isPending = session.status === "pending";
    const statusMap: Record<
      IVedoRoleLimitSession["status"],
      { title: string; subtitle: string; color: number; cardAccent: string; badge: string }
    > = {
      pending: {
        title: "ROL & GUARD LİMİT YAPILANDIRMASI",
        subtitle: "Aşağıdaki guard limitlerini düzenleyip onayladığınızda rol kullanıcıya tanımlanır.",
        color: VEDO_THEME_COLORS.gold,
        cardAccent: "#D4AF37",
        badge: "Onay Bekleniyor"
      },
      completed: {
        title: "ROL VERİLDİ & LİMİTLER KAYDEDİLDİ",
        subtitle: "Role özel guard eşikleri aktif edildi ve rol hedef kullanıcıya atandı.",
        color: VEDO_THEME_COLORS.success,
        cardAccent: "#22C55E",
        badge: "Tamamlandı"
      },
      cancelled: {
        title: "ROL VERME İŞLEMİ İPTAL EDİLDİ",
        subtitle: "İşlem yetkili tarafından iptal edildi; rol ataması ve limit değişikliği yapılmadı.",
        color: VEDO_THEME_COLORS.danger,
        cardAccent: "#EF4444",
        badge: "İptal Edildi"
      },
      expired: {
        title: "OTURUM ZAMAN AŞIMINA UĞRADI",
        subtitle: "5 dakika içinde onay verilmediği için işlem güvenlik amacıyla kapatıldı.",
        color: VEDO_THEME_COLORS.warning,
        cardAccent: "#F59E0B",
        badge: "Süresi Doldu"
      }
    };

    const meta = statusMap[session.status];
    let cardBuffer: Buffer | null = null;
    try {
      cardBuffer = await VedoThemeCard.generate({
        title: meta.title,
        greeting: "Querencia Rol & Yetki Güvenliği,",
        subtitle: meta.subtitle,
        accentColor: meta.cardAccent,
        watermark: "QUERENCIA",
        iconUrl: guild?.iconURL({ extension: "png", size: 128 }) || undefined,
        columns: 3,
        items: [
          {
            icon: "user",
            title: "Hedef Üye",
            description: session.targetTag
          },
          {
            icon: "crown",
            title: "Verilecek Rol",
            description: `@${session.roleName}`
          },
          {
            icon: "bolt",
            title: "Ban Limiti",
            description: `${session.draft.ban} Ban / ${session.draft.windowSec}sn`
          },
          {
            icon: "clock",
            title: "Timeout Limiti",
            description: `${session.draft.timeout} Timeout / ${session.draft.windowSec}sn`
          },
          {
            icon: "trash",
            title: "Kanal Silme",
            description: `${session.draft.channelDelete} Kanal / ${session.draft.windowSec}sn`
          },
          {
            icon: "lock",
            title: "Rol Silme",
            description: `${session.draft.roleDelete} Rol / ${session.draft.windowSec}sn`
          }
        ]
      });
    } catch {}

    const sourceLabel = session.hasExistingRoleLimit
      ? "`Mevcut rol limiti yüklendi`"
      : "`Sunucu varsayılanı yüklendi`";

    const lines = [
      `### ${meta.title}`,
      `› **Kullanıcı:** <@${session.targetUserId}>  •  **Rol:** <@&${session.roleId}>  •  **Yetkili:** <@${session.actorId}>`,
      `› **Durum:** \`${meta.badge}\`  •  **Kaynak:** ${sourceLabel}  •  **Süre Penceresi:** \`${session.draft.windowSec} Saniye\``
    ];

    if (isPending) {
      lines.push(`› **Oturum Bitişi:** <t:${Math.floor(session.expiresAt / 1000)}:R>`);
    }
    if (extraNote) {
      lines.push(`› ${extraNote}`);
    }

    const container = new VedoContainerBuilder().setAccentColor(meta.color);
    if (cardBuffer) {
      container.setImageBuffer(cardBuffer, `vedo-rolver-${session.sessionId}.png`);
    }

    return container
      .addTextDisplay(lines.join("\n"))
      .addSeparator(true, 1)
      .addActionRow([
        {
          type: 2,
          style: 1,
          label: "Limit Belirle",
          custom_id: `vedo_rolver_modal_${session.sessionId}`,
          disabled: !isPending
        },
        {
          type: 2,
          style: 3,
          label: "Onayla ve Rolü Ver",
          custom_id: `vedo_rolver_confirm_${session.sessionId}`,
          disabled: !isPending
        },
        {
          type: 2,
          style: 2,
          label: "Varsayılana Sıfırla",
          custom_id: `vedo_rolver_reset_${session.sessionId}`,
          disabled: !isPending
        },
        {
          type: 2,
          style: 4,
          label: "İptal",
          custom_id: `vedo_rolver_cancel_${session.sessionId}`,
          disabled: !isPending
        }
      ])
      .setFooter("Made by Noz");
  }

  private closeSession(
    session: IVedoRoleLimitSession,
    status: "completed" | "cancelled" | "expired"
  ): void {
    clearTimeout(session.timer);
    session.status = status;
    this.sessions.delete(session.sessionId);
  }

  private buildErrorContainer(title: string, detail: string): VedoContainerBuilder {
    return new VedoContainerBuilder()
      .setAccentColor(VEDO_THEME_COLORS.danger)
      .addTextDisplay(`### ${title}\n› *${detail}*`)
      .addSeparator(true, 1)
      .setFooter("Made by Noz");
  }

  public async handleSlashCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!interaction.guild) {
      return;
    }

    const roleOption = interaction.options.getRole("rol", true);
    const targetUser = interaction.options.getUser("kullanici", true);

    const validation = await this.validateAssignment(
      interaction.guild,
      interaction.user.id,
      roleOption.id,
      targetUser.id
    );

    if (!validation.ok) {
      await interaction.reply(
        this.buildErrorContainer("İşlem Başlatılamadı", validation.reason).toEphemeralReply()
      );
      return;
    }

    await interaction.deferReply();

    const existingRule = this.callbacks.getRoleLimit(validation.role.id);
    const draft = existingRule
      ? VedoRoleLimitManager.roleGuardLimitToDraft(existingRule)
      : { ...this.callbacks.getDefaultLimits() };

    const sessionId = crypto.randomBytes(4).toString("hex");
    const expiresAt = Date.now() + SESSION_TIMEOUT_MS;

    const timer = setTimeout(async () => {
      const active = this.sessions.get(sessionId);
      if (!active || active.status !== "pending") {
        return;
      }
      this.closeSession(active, "expired");
      if (active.editPanel) {
        try {
          const expiredPanel = await this.buildPanelContainer(
            this.client.guilds.cache.get(active.guildId) || null,
            active
          );
          await active.editPanel(expiredPanel.toEditReply());
        } catch {}
      }
    }, SESSION_TIMEOUT_MS);

    if (typeof timer.unref === "function") {
      timer.unref();
    }

    const session: IVedoRoleLimitSession = {
      sessionId,
      guildId: interaction.guild.id,
      actorId: interaction.user.id,
      targetUserId: validation.targetMember.id,
      roleId: validation.role.id,
      roleName: validation.role.name,
      targetTag: validation.targetMember.user?.tag || targetUser.tag || targetUser.id,
      hasExistingRoleLimit: Boolean(existingRule),
      draft,
      expiresAt,
      status: "pending",
      timer,
      editPanel: (payload: any) => interaction.editReply(payload)
    };

    this.sessions.set(sessionId, session);

    const panel = await this.buildPanelContainer(interaction.guild, session);
    await interaction.editReply(panel.toEditReply());
  }

  public async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    const match = interaction.customId.match(/^vedo_rolver_(modal|confirm|reset|cancel)_([a-f0-9]+)$/);
    if (!match) {
      return;
    }

    const action = match[1];
    const sessionId = match[2];
    const session = this.sessions.get(sessionId);

    if (!session || session.status !== "pending") {
      await interaction.reply(
        this.buildErrorContainer(
          "Oturum Bulunamadı",
          "Bu rol verme ekranının süresi dolmuş veya işlem daha önce tamamlanmış."
        ).toEphemeralReply()
      );
      return;
    }

    if (interaction.user.id !== session.actorId) {
      await interaction.reply(
        this.buildErrorContainer(
          "Yetkisiz İşlem",
          "Bu limit paneli yalnızca komutu başlatan yetkili tarafından yönetilebilir."
        ).toEphemeralReply()
      );
      return;
    }

    if (action === "modal") {
      const modal = new ModalBuilder()
        .setCustomId(`vedo_rolver_limits_${session.sessionId}`)
        .setTitle("Role Özel Guard Limitleri");

      const banInput = new TextInputBuilder()
        .setCustomId("vedo_rolver_field_ban")
        .setLabel("Ban Limiti (1-100)")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(3)
        .setValue(String(session.draft.ban));

      const timeoutInput = new TextInputBuilder()
        .setCustomId("vedo_rolver_field_timeout")
        .setLabel("Timeout Limiti (1-100)")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(3)
        .setValue(String(session.draft.timeout));

      const channelInput = new TextInputBuilder()
        .setCustomId("vedo_rolver_field_channel")
        .setLabel("Kanal Silme Limiti (1-100)")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(3)
        .setValue(String(session.draft.channelDelete));

      const roleInput = new TextInputBuilder()
        .setCustomId("vedo_rolver_field_role")
        .setLabel("Rol Silme Limiti (1-100)")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(3)
        .setValue(String(session.draft.roleDelete));

      const windowInput = new TextInputBuilder()
        .setCustomId("vedo_rolver_field_window")
        .setLabel("Süre Penceresi - Saniye (5-86400)")
        .setStyle(TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(5)
        .setValue(String(session.draft.windowSec));

      modal.addComponents(
        new ActionRowBuilder<TextInputBuilder>().addComponents(banInput),
        new ActionRowBuilder<TextInputBuilder>().addComponents(timeoutInput),
        new ActionRowBuilder<TextInputBuilder>().addComponents(channelInput),
        new ActionRowBuilder<TextInputBuilder>().addComponents(roleInput),
        new ActionRowBuilder<TextInputBuilder>().addComponents(windowInput)
      );

      await interaction.showModal(modal);
      return;
    }

    if (action === "reset") {
      await interaction.deferUpdate();
      session.draft = { ...this.callbacks.getDefaultLimits() };
      const resetPanel = await this.buildPanelContainer(
        interaction.guild,
        session,
        "**Bilgi:** `Taslak değerler sunucu varsayılanlarına sıfırlandı.`"
      );
      await interaction.editReply(resetPanel.toEditReply());
      return;
    }

    if (action === "cancel") {
      await interaction.deferUpdate();
      this.closeSession(session, "cancelled");
      const cancelledPanel = await this.buildPanelContainer(interaction.guild, session);
      await interaction.editReply(cancelledPanel.toEditReply());
      return;
    }

    if (action === "confirm") {
      if (!interaction.guild) {
        return;
      }
      await interaction.deferUpdate();

      const recheck = await this.validateAssignment(
        interaction.guild,
        session.actorId,
        session.roleId,
        session.targetUserId
      );

      if (!recheck.ok) {
        await interaction.followUp(
          this.buildErrorContainer("Onay Başarısız", recheck.reason).toEphemeralReply()
        );
        return;
      }

      const roleGuardLimit = VedoRoleLimitManager.draftToRoleGuardLimit(
        session.draft,
        session.actorId
      );

      const alreadyHasRole = recheck.targetMember.roles?.cache?.has(recheck.role.id) ?? false;
      try {
        if (!alreadyHasRole) {
          await recheck.targetMember.roles.add(
            recheck.role,
            `VedoGuard /rolver: <@${session.actorId}> tarafından limitli rol verildi`
          );
        }
      } catch (err: any) {
        await interaction.followUp(
          this.buildErrorContainer(
            "Rol Verilemedi",
            err?.message || "Discord rol atama işlemi sırasında yetki veya hiyerarşi hatası oluştu."
          ).toEphemeralReply()
        );
        return;
      }

      const mongoSaved = await this.callbacks.saveRoleLimit(recheck.role.id, roleGuardLimit);
      this.closeSession(session, "completed");

      const reasonSummary =
        `Ban:${session.draft.ban} Timeout:${session.draft.timeout} ` +
        `KanalSil:${session.draft.channelDelete} RolSil:${session.draft.roleDelete} ` +
        `Pencere:${session.draft.windowSec}sn [Rol:${recheck.role.id}]`;

      await VedoDatabase.logAction(
        session.actorId,
        "roleAssignLimit",
        session.guildId,
        session.targetUserId,
        reasonSummary
      );

      await this.sendAssignmentLog(interaction.guild, session, alreadyHasRole, mongoSaved);

      const noteParts = [
        alreadyHasRole
          ? "**Not:** `Kullanıcı bu role zaten sahipti; rolün guard limitleri güncellendi.`"
          : "**Sonuç:** `Rol başarıyla atandı ve role özel guard limitleri aktif edildi.`",
        `**Kayıt:** ${mongoSaved ? "`config.json + MongoDB`" : "`config.json (Yerel)`"}`
      ];

      const completedPanel = await this.buildPanelContainer(
        interaction.guild,
        session,
        noteParts.join("  •  ")
      );
      await interaction.editReply(completedPanel.toEditReply());
    }
  }

  public async handleModalSubmit(interaction: ModalSubmitInteraction): Promise<void> {
    if (!interaction.customId.startsWith("vedo_rolver_limits_")) {
      return;
    }

    const sessionId = interaction.customId.replace("vedo_rolver_limits_", "");
    const session = this.sessions.get(sessionId);

    if (!session || session.status !== "pending") {
      await interaction.reply(
        this.buildErrorContainer(
          "Oturum Bulunamadı",
          "Bu limit formu artık geçerli değil veya oturum süresi dolmuş."
        ).toEphemeralReply()
      );
      return;
    }

    if (interaction.user.id !== session.actorId) {
      await interaction.reply(
        this.buildErrorContainer(
          "Yetkisiz İşlem",
          "Bu limit formunu yalnızca komutu başlatan yetkili gönderebilir."
        ).toEphemeralReply()
      );
      return;
    }

    const parsed = VedoRoleLimitManager.parseModalValues({
      ban: interaction.fields.getTextInputValue("vedo_rolver_field_ban"),
      timeout: interaction.fields.getTextInputValue("vedo_rolver_field_timeout"),
      channelDelete: interaction.fields.getTextInputValue("vedo_rolver_field_channel"),
      roleDelete: interaction.fields.getTextInputValue("vedo_rolver_field_role"),
      windowSec: interaction.fields.getTextInputValue("vedo_rolver_field_window")
    });

    if (!parsed.ok) {
      await interaction.reply(
        this.buildErrorContainer("Geçersiz Limit Değeri", parsed.error).toEphemeralReply()
      );
      return;
    }

    session.draft = parsed.draft;
    const updatedPanel = await this.buildPanelContainer(
      interaction.guild,
      session,
      "**Taslak Güncellendi:** `Onaylamak için 'Onayla ve Rolü Ver' butonuna basın.`"
    );

    const anyInteraction = interaction as any;
    if (typeof anyInteraction.deferUpdate === "function") {
      await anyInteraction.deferUpdate();
      try {
        await interaction.editReply(updatedPanel.toEditReply());
      } catch {
        if (session.editPanel) {
          await session.editPanel(updatedPanel.toEditReply()).catch(() => {});
        }
      }
      return;
    }

    if (session.editPanel) {
      await session.editPanel(updatedPanel.toEditReply()).catch(() => {});
    }

    const ackContainer = new VedoContainerBuilder()
      .setAccentColor(VEDO_THEME_COLORS.success)
      .addTextDisplay(
        `### Limit Taslağı Güncellendi\n` +
        `› **Ban:** \`${session.draft.ban}\`  •  **Timeout:** \`${session.draft.timeout}\`  •  **Kanal Silme:** \`${session.draft.channelDelete}\`  •  **Rol Silme:** \`${session.draft.roleDelete}\`  •  **Pencere:** \`${session.draft.windowSec}sn\``
      )
      .setFooter("Made by Noz");
    await interaction.reply(ackContainer.toEphemeralReply());
  }

  private async sendAssignmentLog(
    guild: Guild,
    session: IVedoRoleLimitSession,
    alreadyHasRole: boolean,
    mongoSaved: boolean
  ): Promise<void> {
    const logChannelId = this.callbacks.getLogChannelId();
    if (!logChannelId) {
      return;
    }

    const logChannel = guild.channels?.cache?.get(logChannelId) as TextChannel | undefined;
    if (!logChannel || typeof logChannel.send !== "function") {
      return;
    }

    let cardBuffer: Buffer | null = null;
    try {
      cardBuffer = await VedoThemeCard.generate({
        title: "ROL & LİMİT DENETİM KAYDI",
        greeting: "Yetki ve Guard Güncellemesi,",
        subtitle: "Bir kullanıcıya rol atandı ve o role özel koruma limitleri tanımlandı.",
        accentColor: "#22C55E",
        watermark: "QUERENCIA",
        iconUrl: guild.iconURL({ extension: "png", size: 128 }) || undefined,
        columns: 3,
        items: [
          {
            icon: "user",
            title: "Hedef Üye",
            description: session.targetTag
          },
          {
            icon: "crown",
            title: "Atanan Rol",
            description: `@${session.roleName}`
          },
          {
            icon: "shield",
            title: "İşlemi Yapan",
            description: session.actorId
          },
          {
            icon: "bolt",
            title: "Ban / Timeout",
            description: `${session.draft.ban} Ban / ${session.draft.timeout} Timeout`
          },
          {
            icon: "trash",
            title: "Kanal / Rol Silme",
            description: `${session.draft.channelDelete} Kanal / ${session.draft.roleDelete} Rol`
          },
          {
            icon: "clock",
            title: "Süre Penceresi",
            description: `${session.draft.windowSec} Saniye`
          }
        ]
      });
    } catch {}

    const logContainer = new VedoContainerBuilder().setAccentColor(VEDO_THEME_COLORS.success);
    if (cardBuffer) {
      logContainer.setImageBuffer(cardBuffer, "vedo-rolver-log.png");
    }

    logContainer
      .addTextDisplay(
        `### Rol Verildi ve Guard Limitleri Tanımlandı\n` +
        `› **Yetkili:** <@${session.actorId}>  •  **Kullanıcı:** <@${session.targetUserId}>  •  **Rol:** <@&${session.roleId}>\n` +
        `› **Durum:** \`${alreadyHasRole ? "Rol zaten mevcuttu (Limit güncellendi)" : "Rol atandı"}\`  •  **Kayıt:** \`${mongoSaved ? "Kalıcı (MongoDB + Config)" : "Config"}\`\n` +
        `› **Zaman:** <t:${Math.floor(Date.now() / 1000)}:R>`
      )
      .addSeparator(true, 1)
      .setFooter("Made by Noz");

    await logChannel.send(logContainer.toReply()).catch(() => {});
  }
}
