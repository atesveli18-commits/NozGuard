import {
  Client,
  Guild,
  TextChannel,
  ButtonInteraction,
  ModalSubmitInteraction,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ChannelType,
  PermissionsBitField,
  MessageFlags
} from "discord.js";
import { VedoContainerBuilder, VEDO_THEME_COLORS } from "./VedoContainerBuilder";
import { VedoThemeCard } from "./VedoThemeCard";

export interface IVedoTicketConfig {
  ticketCategoryId?: string;
  staffRoleId?: string;
  registeredRoleId?: string;
  unregisteredRoleId?: string;
}

function formatTicketError(error: any): string {
  const code = error?.code;
  if (code === 50013) {
    return "Botun sunucuda gerekli yetkisi eksik (Kanalları Yönet / Dosya Ekle).";
  }
  if (code === 30013) {
    return "Mülakat kategorisi 50 kanal sınırına ulaşmış.";
  }
  if (code === 50035) {
    return "Mülakat kanalı veya kategori bilgisi geçersiz.";
  }
  const msg = String(error?.message || "Mülakat odası oluşturulurken beklenmeyen bir hata oluştu.");
  return msg.length > 140 ? `${msg.slice(0, 137)}...` : msg;
}

function withTicketTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  });
}

export class VedoTicketManager {
  private client: Client;
  private config: IVedoTicketConfig;

  constructor(client: Client, config: IVedoTicketConfig) {
    this.client = client;
    this.config = config;
  }

  public updateConfig(newConfig: Partial<IVedoTicketConfig>): void {
    this.config = { ...this.config, ...newConfig };
  }

  public getConfig(): IVedoTicketConfig {
    return this.config;
  }

  public async getPanelContainer(guild?: Guild | null): Promise<VedoContainerBuilder> {
    const regRoleMention = this.config.registeredRoleId ? `<@&${this.config.registeredRoleId}>` : "@Querencia";
    const unregRoleMention = this.config.unregisteredRoleId ? `<@&${this.config.unregisteredRoleId}>` : "@Mülakat";

    const cardBuffer = await VedoThemeCard.generate({
      title: "ÖZEL MÜLAKAT SİSTEMİ",
      greeting: "Merhaba Querencia üyeleri,",
      subtitle: "Sunucumuza katılmak ve yetkili ekibimizle mülakat yapmak için aşağıdaki butondan başvurunuzu iletin.",
      accentColor: "#D4AF37",
      watermark: "QUERENCIA",
      iconUrl: guild?.iconURL({ extension: "png", size: 128 }) || undefined,
      columns: 3,
      items: [
        {
          icon: "user",
          title: "OOC İSİM & YAŞ",
          description: "Başvuruda gerçek isminiz ve yaşınız."
        },
        {
          icon: "bell",
          title: "Prime Saatler",
          description: "20.00 - 12.00 arası aktiflik durumu."
        },
        {
          icon: "alert",
          title: "3 Strike Kuralı",
          description: "3 Strike atılma kuralı kabul onayı."
        },
        {
          icon: "target",
          title: "K/DA",
          description: "Oyun içi K/DA oranınızı paylaşınız."
        },
        {
          icon: "file",
          title: "Biyografi (Zorunlu)",
          description: "Formda kısa biyografi doldurmak zorunludur.",
          accent: "#F59E0B"
        },
        {
          icon: "bolt",
          title: "Kill POV Videosu",
          description: "Mülakat odasına Kill POV videosu atınız.",
          accent: "#F59E0B"
        }
      ]
    });

    return new VedoContainerBuilder()
      .setAccentColor(VEDO_THEME_COLORS.gold)
      .setImageBuffer(cardBuffer, "vedo-mulakat-panel.png")
      .addTextDisplay(
        `› **Zorunlu Şart:** Başvuru formunda **Biyografi** doldurmak zorunludur; başvurunuz açıldığında odanıza **Kill POV** videonuzu veya linkinizi gönderiniz.\n` +
        `› **Verilecek Rol:** ${regRoleMention}  •  **Alınacak Rol:** ${unregRoleMention}  •  *Sonuç DM ile bildirilir*`
      )
      .addSeparator(true, 1)
      .addActionRow([
        {
          type: 2,
          style: 2,
          label: "Mülakat Başvurusu Yap",
          custom_id: "vedo_ticket_apply_btn"
        }
      ])
      .setFooter("Made by Noz");
  }

  public async showApplicationModal(interaction: ButtonInteraction): Promise<void> {
    if (interaction.replied || interaction.deferred) {
      return;
    }

    const modal = new ModalBuilder()
      .setCustomId("vedo_ticket_modal_submit")
      .setTitle("Mülakat Başvuru Formu");

    const nameAgeInput = new TextInputBuilder()
      .setCustomId("vedo_ticket_field_name_age")
      .setLabel("OOC İSİM & YAŞ")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("Örn: Ahmet / 22")
      .setRequired(true)
      .setMaxLength(40);

    const hoursInput = new TextInputBuilder()
      .setCustomId("vedo_ticket_field_hours")
      .setLabel("Prime Saatler Oyunda mısınız? 20.00 12.00")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("Evet / Hayır")
      .setRequired(true);

    const strikeInput = new TextInputBuilder()
      .setCustomId("vedo_ticket_field_strike")
      .setLabel("3 Strike Atılma Kuralı Kabulü")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("Kabul Ediyorum / Etmiyorum")
      .setRequired(true);

    const kdaInput = new TextInputBuilder()
      .setCustomId("vedo_ticket_field_kda")
      .setLabel("K/DA")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("K/DA bilginiz")
      .setRequired(true)
      .setMaxLength(16);

    const bioInput = new TextInputBuilder()
      .setCustomId("vedo_ticket_field_bio")
      .setLabel("Biyografi (Zorunlu)")
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder("Kendinizi kısaca tanıtınız (deneyim, geçmiş ekipler, oyun tarzı vb.)")
      .setRequired(true)
      .setMinLength(1)
      .setMaxLength(1000);

    modal.addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(nameAgeInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(hoursInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(strikeInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(kdaInput),
      new ActionRowBuilder<TextInputBuilder>().addComponents(bioInput)
    );

    try {
      await interaction.showModal(modal);
    } catch (error) {
      console.error("[VedoGuard] Modal açılamadı:", error);
    }
  }

  public async handleModalSubmit(interaction: ModalSubmitInteraction): Promise<void> {
    if (!interaction.guild) {
      return;
    }

    const guild = interaction.guild;
    const user = interaction.user;

    try {
      if (!interaction.replied && !interaction.deferred) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      }
    } catch {
      return;
    }

    const sendEphemeralResult = async (container: VedoContainerBuilder): Promise<void> => {
      try {
        await interaction.editReply(container.toEditReply());
      } catch (editErr) {
        console.error("[VedoTicketManager] editReply hatası:", editErr);
        try {
          await interaction.followUp(container.toEphemeralReply());
        } catch (followErr) {
          console.error("[VedoTicketManager] followUp hatası:", followErr);
        }
      }
    };

    try {
      const getFieldSafe = (fieldId: string): string => {
        try {
          return interaction.fields.getTextInputValue(fieldId).trim();
        } catch {
          return "";
        }
      };

      const oocNameAge =
        getFieldSafe("vedo_ticket_field_name_age") ||
        [getFieldSafe("vedo_ticket_field_name"), getFieldSafe("vedo_ticket_field_age")]
          .filter(Boolean)
          .join(" / ");
      const primeHours = getFieldSafe("vedo_ticket_field_hours");
      const strikeAccept = getFieldSafe("vedo_ticket_field_strike");
      const kda = getFieldSafe("vedo_ticket_field_kda");
      const biography = getFieldSafe("vedo_ticket_field_bio");

      if (!oocNameAge || !biography) {
        const errText = !biography
          ? "Biyografi alanı boş bırakılamaz. Lütfen kendinizi tanıtan kısa bir biyografi yazarak tekrar başvurunuz."
          : "OOC İsim & Yaş alanı boş bırakılamaz.";
        const validationErr = new VedoContainerBuilder()
          .setAccentColor(VEDO_THEME_COLORS.danger)
          .addTextDisplay(
            `### Eksik Başvuru Bilgisi\n` +
            `› *${errText}*`
          )
          .setFooter("Made by Noz");
        await sendEphemeralResult(validationErr);
        return;
      }

      const botMember = guild.members?.me;
      if (botMember && !botMember.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
        const permErr = new VedoContainerBuilder()
          .setAccentColor(VEDO_THEME_COLORS.danger)
          .addTextDisplay(
            `### Yetki Eksik\n` +
            `› *Botun mülakat odası açabilmesi için 'Kanalları Yönet' yetkisine sahip olması gerekir.*`
          )
          .setFooter("Made by Noz");
        await sendEphemeralResult(permErr);
        return;
      }

      const permissionOverwrites: any[] = [
        {
          id: guild.id,
          deny: [PermissionsBitField.Flags.ViewChannel]
        },
        {
          id: user.id,
          allow: [
            PermissionsBitField.Flags.ViewChannel,
            PermissionsBitField.Flags.SendMessages,
            PermissionsBitField.Flags.ReadMessageHistory,
            PermissionsBitField.Flags.AttachFiles,
            PermissionsBitField.Flags.EmbedLinks
          ]
        }
      ];

      const botId = this.client.user?.id || botMember?.id;
      if (botId) {
        permissionOverwrites.push({
          id: botId,
          allow: [
            PermissionsBitField.Flags.ViewChannel,
            PermissionsBitField.Flags.SendMessages,
            PermissionsBitField.Flags.ManageChannels,
            PermissionsBitField.Flags.ReadMessageHistory,
            PermissionsBitField.Flags.AttachFiles,
            PermissionsBitField.Flags.EmbedLinks
          ]
        });
      }

      if (
        this.config.staffRoleId &&
        this.config.staffRoleId !== guild.id &&
        guild.roles.cache.has(this.config.staffRoleId)
      ) {
        permissionOverwrites.push({
          id: this.config.staffRoleId,
          allow: [
            PermissionsBitField.Flags.ViewChannel,
            PermissionsBitField.Flags.SendMessages,
            PermissionsBitField.Flags.ReadMessageHistory,
            PermissionsBitField.Flags.AttachFiles
          ]
        });
      }

      const rawSlug = user.username
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "")
        .slice(0, 24);
      const channelName = `mulakat-${rawSlug || user.id.slice(-6)}`;

      let validParentId: string | undefined;
      if (this.config.ticketCategoryId) {
        let category = guild.channels.cache.get(this.config.ticketCategoryId) || null;
        if (!category && typeof guild.channels.fetch === "function") {
          category = await guild.channels.fetch(this.config.ticketCategoryId).catch(() => null);
        }
        if (category && category.type === ChannelType.GuildCategory) {
          validParentId = category.id;
        }
      }

      let ticketChannel: any;
      try {
        ticketChannel = await withTicketTimeout(
          guild.channels.create({
            name: channelName,
            type: ChannelType.GuildText,
            parent: validParentId,
            permissionOverwrites
          }),
          15000,
          "Mülakat odası oluşturulurken zaman aşımı oluştu"
        );
      } catch (createErr: any) {
        if (!validParentId || createErr?.code === 50013) {
          throw createErr;
        }
        console.warn(
          "[VedoTicketManager] Kategori içinde oda açılamadı, kategorisiz deneniyor:",
          createErr?.code || createErr?.message
        );
        ticketChannel = await withTicketTimeout(
          guild.channels.create({
            name: channelName,
            type: ChannelType.GuildText,
            permissionOverwrites
          }),
          15000,
          "Mülakat odası oluşturulurken zaman aşımı oluştu"
        );
      }

      let cardBuffer: Buffer | null = null;
      try {
        cardBuffer = await VedoThemeCard.generate({
          title: "YENİ MÜLAKAT BAŞVURUSU",
          greeting: "Aday Başvuru Dosyası,",
          subtitle: "Adayın ilettiği form yanıtları aşağıdadır. Ekibinizle değerlendirip kararınızı veriniz.",
          accentColor: "#D4AF37",
          watermark: "QUERENCIA",
          iconUrl: guild.iconURL({ extension: "png", size: 128 }) || undefined,
          columns: 3,
          items: [
            {
              icon: "user",
              title: "Aday",
              description: user.tag
            },
            {
              icon: "file",
              title: "OOC İsim & Yaş",
              description: oocNameAge
            },
            {
              icon: "bell",
              title: "Prime Saatler (20.00 - 12.00)",
              description: primeHours
            },
            {
              icon: "alert",
              title: "3 Strike Kuralı",
              description: strikeAccept
            },
            {
              icon: "target",
              title: "K/DA",
              description: kda
            },
            {
              icon: "bolt",
              title: "Kill POV Videosu",
              description: "Bu odaya video veya klip linki bekleniyor",
              accent: "#F59E0B"
            }
          ]
        });
      } catch (cardErr) {
        console.error("[VedoTicketManager] Başvuru kartı oluşturulamadı:", cardErr);
      }

      const safeBio = biography.length > 950 ? `${biography.slice(0, 947)}...` : biography;
      const sanitizedBio = safeBio.replace(/```/g, "'''");
      const staffMention = this.config.staffRoleId ? `<@&${this.config.staffRoleId}>` : "Yetkililer";
      const buildTicketContainer = (includeImage: boolean): VedoContainerBuilder => {
        const builder = new VedoContainerBuilder()
          .setHeaderNotice(`${staffMention} <@${user.id}>`)
          .setAccentColor(VEDO_THEME_COLORS.gold);

        if (includeImage && cardBuffer) {
          builder
            .setImageBuffer(cardBuffer, "vedo-basvuru-karti.png")
            .addTextDisplay(
              `› **Aday:** <@${user.id}>  •  **Tarih:** <t:${Math.floor(Date.now() / 1000)}:R>\n` +
              `› **Biyografi (Zorunlu):**\n\`\`\`text\n${sanitizedBio}\n\`\`\`\n` +
              `› **Kill POV Videosu:** <@${user.id}>, lütfen Kill POV videonuzu (video dosyası veya YouTube/Medal/Streamable linki) **bu odaya** gönderiniz.`
            );
        } else {
          builder.addTextDisplay(
            `### Yeni Mülakat Başvurusu\n` +
            `› **Aday:** <@${user.id}> (\`${user.tag}\`)\n` +
            `› **OOC İsim & Yaş:** \`${oocNameAge}\`  •  **K/DA:** \`${kda}\`\n` +
            `› **Prime Saatler:** \`${primeHours}\`  •  **3 Strike:** \`${strikeAccept}\`  •  **Tarih:** <t:${Math.floor(Date.now() / 1000)}:R>\n` +
            `› **Biyografi (Zorunlu):**\n\`\`\`text\n${sanitizedBio}\n\`\`\`\n` +
            `› **Kill POV Videosu:** <@${user.id}>, lütfen Kill POV videonuzu (video dosyası veya klip linki) **bu odaya** gönderiniz.`
          );
        }

        return builder
          .addSeparator(true, 1)
          .addActionRow([
            {
              type: 2,
              style: 3,
              label: "Kabul Et",
              custom_id: `vedo_ticket_approve_${user.id}`
            },
            {
              type: 2,
              style: 4,
              label: "Reddet",
              custom_id: `vedo_ticket_reject_${user.id}`
            },
            {
              type: 2,
              style: 2,
              label: "Odayı Sil",
              custom_id: "vedo_ticket_close_btn"
            }
          ])
          .setFooter("Made by Noz");
      };

      const primaryContainer = buildTicketContainer(Boolean(cardBuffer));
      try {
        await ticketChannel.send(primaryContainer.toReply());
      } catch (sendErr) {
        console.error("[VedoTicketManager] Görselli kart gönderilemedi, metin moduna geçiliyor:", sendErr);
        if (cardBuffer) {
          await ticketChannel.send(buildTicketContainer(false).toReply());
        } else {
          throw sendErr;
        }
      }

      const replyContainer = new VedoContainerBuilder()
        .setAccentColor(VEDO_THEME_COLORS.success)
        .addTextDisplay(
          `### Başvurunuz Alındı\n` +
          `› **Mülakat Odanız:** <#${ticketChannel.id}>\n` +
          `› *Yetkililerimiz incelemesi için lütfen açılan odada **Kill POV** videonuzu paylaşınız.*`
        )
        .addSeparator(true, 1)
        .setFooter("Made by Noz");

      await sendEphemeralResult(replyContainer);
    } catch (error: any) {
      console.error("[VedoTicketManager] Mülakat başvurusu işlenemedi:", error);
      const errContainer = new VedoContainerBuilder()
        .setAccentColor(VEDO_THEME_COLORS.danger)
        .addTextDisplay(
          `### Başvuru İşlenemedi\n` +
          `› **Detay:** ${formatTicketError(error)}\n` +
          `› *Lütfen bir sunucu yetkilisi ile iletişime geçiniz.*`
        )
        .setFooter("Made by Noz");
      await sendEphemeralResult(errContainer);
    }
  }

  private async sendDecisionDM(
    guild: Guild,
    targetUserId: string,
    actorId: string,
    decision: "approved" | "rejected",
    resolvedMember?: any
  ): Promise<boolean> {
    let targetUser: any = resolvedMember?.user || null;
    if (!targetUser && this.client.users) {
      try {
        targetUser = await withTicketTimeout(
          this.client.users.fetch(targetUserId),
          8000,
          "Kullanıcı bilgisi alınırken zaman aşımı"
        );
      } catch {
        targetUser = this.client.users.cache?.get(targetUserId) || null;
      }
    }

    if (!targetUser || typeof targetUser.send !== "function") {
      return false;
    }

    const isApproved = decision === "approved";
    const regRoleMention = this.config.registeredRoleId
      ? `<@&${this.config.registeredRoleId}>`
      : "@Querencia";
    const resultText = isApproved
      ? `Tebrikler! Mülakat başvurunuz onaylandı ve ${regRoleMention} rolünüz tanımlandı.`
      : `Maalesef mülakat başvurunuz yetkili ekibimiz tarafından olumlu değerlendirilmedi.`;

    const dmContainer = new VedoContainerBuilder()
      .setAccentColor(isApproved ? VEDO_THEME_COLORS.success : VEDO_THEME_COLORS.danger)
      .addTextDisplay(
        `### ${isApproved ? "Mülakat Başvurunuz Kabul Edildi" : "Mülakat Başvurunuz Reddedildi"}\n` +
        `› **Sunucu:** ${guild.name || "Querencia"}\n` +
        `› **Değerlendiren Yetkili:** <@${actorId}>\n` +
        `› **Sonuç:** ${resultText}\n` +
        `› **Tarih:** <t:${Math.floor(Date.now() / 1000)}:R>`
      )
      .addSeparator(true, 1)
      .setFooter("Made by Noz");

    try {
      await withTicketTimeout(
        targetUser.send(dmContainer.toReply()),
        10000,
        "DM gönderimi zaman aşımına uğradı"
      );
      return true;
    } catch (error) {
      console.warn(`[VedoTicketManager] Adaya DM gönderilemedi (${targetUserId}):`, error);
      return false;
    }
  }

  private async sendDecisionReply(
    interaction: ButtonInteraction,
    container: VedoContainerBuilder
  ): Promise<void> {
    try {
      await interaction.editReply(container.toEditReply());
    } catch {
      await interaction.followUp(container.toReply()).catch(() => {});
    }
  }

  public async handleButtonInteraction(interaction: ButtonInteraction): Promise<void> {
    if (!interaction.guild || !interaction.member) {
      return;
    }

    if (interaction.customId === "vedo_ticket_apply_btn") {
      await this.showApplicationModal(interaction);
      return;
    }

    if (interaction.customId === "vedo_ticket_close_btn") {
      const closingContainer = new VedoContainerBuilder()
        .setAccentColor(VEDO_THEME_COLORS.warning)
        .addTextDisplay(
          `### Oda Kapatılıyor\n` +
          `› *Bu mülakat odası 5 saniye içerisinde silinecektir.*`
        )
        .setFooter("Made by Noz");

      try {
        if (!interaction.replied && !interaction.deferred) {
          await interaction.reply(closingContainer.toEphemeralReply());
        }
      } catch {}
      setTimeout(() => {
        interaction.channel?.delete().catch(() => {});
      }, 5000);
      return;
    }

    const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
    const hasStaffRole = this.config.staffRoleId && member?.roles.cache.has(this.config.staffRoleId);
    const isAdmin = member?.permissions.has(PermissionsBitField.Flags.Administrator);

    if (!hasStaffRole && !isAdmin && interaction.user.id !== interaction.guild.ownerId) {
      const deniedContainer = new VedoContainerBuilder()
        .setAccentColor(VEDO_THEME_COLORS.danger)
        .addTextDisplay(
          `### Yetkisiz İşlem\n` +
          `› *Bu işlemi gerçekleştirmek için mülakat yetkisine sahip olmalısınız.*`
        )
        .setFooter("Made by Noz");

      try {
        if (!interaction.replied && !interaction.deferred) {
          await interaction.reply(deniedContainer.toEphemeralReply());
        }
      } catch {}
      return;
    }

    if (interaction.customId.startsWith("vedo_ticket_approve_")) {
      try {
        if (!interaction.replied && !interaction.deferred) {
          await interaction.deferReply();
        }
      } catch {
        return;
      }

      const targetUserId = interaction.customId.replace("vedo_ticket_approve_", "");
      const targetMember = await interaction.guild.members.fetch(targetUserId).catch(() => null);

      if (targetMember) {
        if (this.config.unregisteredRoleId && targetMember.roles.cache.has(this.config.unregisteredRoleId)) {
          await targetMember.roles.remove(this.config.unregisteredRoleId).catch(() => {});
        }
        if (this.config.registeredRoleId) {
          await targetMember.roles.add(this.config.registeredRoleId).catch(() => {});
        }
      }

      const dmSent = await this.sendDecisionDM(
        interaction.guild,
        targetUserId,
        interaction.user.id,
        "approved",
        targetMember
      );
      const dmStatus = dmSent ? "`Gönderildi`" : "`İletilemedi (DM Kapalı)`";

      const regRoleMention = this.config.registeredRoleId ? `<@&${this.config.registeredRoleId}>` : "@querencia";
      const unregRoleMention = this.config.unregisteredRoleId ? `<@&${this.config.unregisteredRoleId}>` : "@Mülakat";

      const approveContainer = new VedoContainerBuilder()
        .setAccentColor(VEDO_THEME_COLORS.success)
        .addTextDisplay(
          `### Mülakat Onaylandı\n` +
          `› **Onaylanan Üye:** <@${targetUserId}>\n` +
          `› **Onaylayan Yetkili:** <@${interaction.user.id}>\n` +
          `› **İşlem Zamanı:** <t:${Math.floor(Date.now() / 1000)}:R>\n` +
          `› **Rol Aktarımı:** ${unregRoleMention} alındı — ${regRoleMention} verildi\n` +
          `› **DM Bildirimi:** ${dmStatus}`
        )
        .addSeparator(true, 1)
        .setFooter("Made by Noz");

      await this.sendDecisionReply(interaction, approveContainer);
      return;
    }

    if (interaction.customId.startsWith("vedo_ticket_reject_")) {
      try {
        if (!interaction.replied && !interaction.deferred) {
          await interaction.deferReply();
        }
      } catch {
        return;
      }

      const targetUserId = interaction.customId.replace("vedo_ticket_reject_", "");
      const targetMember = await interaction.guild.members.fetch(targetUserId).catch(() => null);
      const dmSent = await this.sendDecisionDM(
        interaction.guild,
        targetUserId,
        interaction.user.id,
        "rejected",
        targetMember
      );
      const dmStatus = dmSent ? "`Gönderildi`" : "`İletilemedi (DM Kapalı)`";

      const rejectContainer = new VedoContainerBuilder()
        .setAccentColor(VEDO_THEME_COLORS.danger)
        .addTextDisplay(
          `### Mülakat Başvurusu Reddedildi\n` +
          `› **Aday:** <@${targetUserId}>\n` +
          `› **Reddeden Yetkili:** <@${interaction.user.id}>\n` +
          `› **İşlem Zamanı:** <t:${Math.floor(Date.now() / 1000)}:R>\n` +
          `› **DM Bildirimi:** ${dmStatus}\n` +
          `› **Durum:** *Yetkili incelemesi sonucunda olumsuz değerlendirildi.*`
        )
        .addSeparator(true, 1)
        .setFooter("Made by Noz");

      await this.sendDecisionReply(interaction, rejectContainer);
      return;
    }
  }
}
