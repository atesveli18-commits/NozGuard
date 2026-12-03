import {
  Collection,
  MessageFlags,
  PermissionsBitField,
  Routes
} from "discord.js";
import { VedoCriticalGuard } from "../src/vedo/VedoCriticalGuard";
import { VedoDatabase } from "../src/vedo/VedoDatabase";
import { VedoGuardBot, IVedoGuardConfig } from "../src/vedo/VedoGuardBot";

describe("Whitelist & Critical Guard (URL / Guild / Bot / Webhook) Tests", () => {
  const createdBots: VedoGuardBot[] = [];

  const guildId = "1574831485385572422";
  const serverOwnerId = "100000000000000001";
  const botOwnerId = "791914260564672512";
  const whitelistedUserId = "200000000000000002";
  const plainUserId = "300000000000000003";
  const logChannelId = "1574839308458664136";
  const fallbackRoleId = "1574857531069567079";

  const createTestConfig = (overrides: Partial<IVedoGuardConfig> = {}): IVedoGuardConfig => ({
    guildId,
    botOwnerId,
    botOfflineMode: false,
    logChannelId,
    registeredRoleId: fallbackRoleId,
    whitelistedUsers: [whitelistedUserId],
    whitelistedRoles: [],
    limits: {
      ban: { limit: 3, windowMs: 10000 },
      timeout: { limit: 3, windowMs: 10000 },
      channelDelete: { limit: 2, windowMs: 10000 },
      roleDelete: { limit: 2, windowMs: 10000 },
      spam: {
        messageThreshold: 5,
        windowMs: 3000,
        maxWarnings: 2,
        timeoutDurationMs: 300000
      }
    },
    ...overrides
  });

  function createBotWithMocks(overrides: Partial<IVedoGuardConfig> = {}) {
    const bot = new VedoGuardBot(createTestConfig(overrides));
    createdBots.push(bot);
    jest.spyOn(bot as any, "saveConfig").mockImplementation(() => {});
    jest.spyOn(VedoDatabase, "saveWhitelist").mockResolvedValue(true);
    jest.spyOn(VedoDatabase, "logAction").mockResolvedValue(undefined as any);
    return bot;
  }

  afterEach(async () => {
    jest.restoreAllMocks();
    while (createdBots.length > 0) {
      const bot = createdBots.pop();
      if (bot) {
        bot.roleLimitManager.clearAllSessions();
        await bot.client.destroy();
      }
    }
  });

  it("should allow only Server Owner and Bot Owner to manage /whitelist and /guard whitelist", async () => {
    const bot = createBotWithMocks({ whitelistedUsers: [whitelistedUserId] });

    const mockGuild: any = {
      id: guildId,
      ownerId: serverOwnerId,
      iconURL: () => null
    };

    const whitelistedReply = jest.fn().mockResolvedValue({});
    await (bot as any).handleSlashCommand({
      commandName: "whitelist",
      guild: mockGuild,
      user: { id: whitelistedUserId },
      options: {
        getSubcommand: jest.fn(() => "ekle"),
        getUser: jest.fn(() => ({ id: plainUserId })),
        getRole: jest.fn(() => null)
      },
      reply: whitelistedReply
    });
    expect(whitelistedReply).toHaveBeenCalledTimes(1);
    expect(whitelistedReply.mock.calls[0][0].flags).toContain(MessageFlags.Ephemeral);
    expect((bot as any).config.whitelistedUsers).not.toContain(plainUserId);

    const guardWlReply = jest.fn().mockResolvedValue({});
    await (bot as any).handleSlashCommand({
      commandName: "guard",
      guild: mockGuild,
      user: { id: whitelistedUserId },
      options: {
        getSubcommand: jest.fn(() => "whitelist"),
        getString: jest.fn(() => "ekle"),
        getUser: jest.fn(() => ({ id: plainUserId })),
        getRole: jest.fn(() => null)
      },
      reply: guardWlReply
    });
    expect(guardWlReply).toHaveBeenCalledTimes(1);
    expect(guardWlReply.mock.calls[0][0].flags).toContain(MessageFlags.Ephemeral);
    expect((bot as any).config.whitelistedUsers).not.toContain(plainUserId);

    const ownerAddReply = jest.fn().mockResolvedValue({});
    await (bot as any).handleSlashCommand({
      commandName: "whitelist",
      guild: mockGuild,
      user: { id: serverOwnerId },
      options: {
        getSubcommand: jest.fn(() => "ekle"),
        getUser: jest.fn(() => ({ id: plainUserId })),
        getRole: jest.fn(() => null)
      },
      reply: ownerAddReply
    });
    expect(ownerAddReply).toHaveBeenCalledTimes(1);
    expect(ownerAddReply.mock.calls[0][0].flags).toContain(MessageFlags.IsComponentsV2);
    expect(ownerAddReply.mock.calls[0][0].embeds).toBeUndefined();
    expect((bot as any).config.whitelistedUsers).toContain(plainUserId);

    const listEditReply = jest.fn().mockResolvedValue({});
    await (bot as any).handleSlashCommand({
      commandName: "whitelist",
      guild: mockGuild,
      user: { id: botOwnerId },
      options: {
        getSubcommand: jest.fn(() => "liste")
      },
      deferReply: jest.fn().mockResolvedValue(undefined),
      editReply: listEditReply
    });
    expect(listEditReply).toHaveBeenCalledTimes(1);
    const listSerialized = JSON.stringify(listEditReply.mock.calls[0][0].components[0].toJSON());
    expect(listSerialized).toContain(plainUserId);
    expect(listSerialized).toContain("Made by Noz");

    const removeReply = jest.fn().mockResolvedValue({});
    await (bot as any).handleSlashCommand({
      commandName: "whitelist",
      guild: mockGuild,
      user: { id: botOwnerId },
      options: {
        getSubcommand: jest.fn(() => "cikar"),
        getUser: jest.fn(() => ({ id: plainUserId })),
        getRole: jest.fn(() => null)
      },
      reply: removeReply
    });
    expect((bot as any).config.whitelistedUsers).not.toContain(plainUserId);
  });

  it("should grant whitelisted non-admin members access to management commands except /bot and /whitelist", async () => {
    const bot = createBotWithMocks({ whitelistedUsers: [whitelistedUserId] });

    const nonAdminWhitelistMember: any = {
      id: whitelistedUserId,
      permissions: new PermissionsBitField([]),
      roles: { cache: new Collection<string, any>() }
    };

    const nonAdminPlainMember: any = {
      id: plainUserId,
      permissions: new PermissionsBitField([]),
      roles: { cache: new Collection<string, any>() }
    };

    const mockGuild: any = {
      id: guildId,
      ownerId: serverOwnerId,
      members: {
        cache: new Collection<string, any>([
          [whitelistedUserId, nonAdminWhitelistMember],
          [plainUserId, nonAdminPlainMember]
        ]),
        fetch: jest.fn(async (id: string) =>
          id === whitelistedUserId ? nonAdminWhitelistMember : nonAdminPlainMember
        )
      }
    };

    const allowedAdminCmd = await bot.hasCommandAccess(
      {
        guild: mockGuild,
        user: { id: whitelistedUserId },
        member: nonAdminWhitelistMember
      } as any,
      PermissionsBitField.Flags.Administrator
    );
    expect(allowedAdminCmd).toBe(true);

    const deniedPlainCmd = await bot.hasCommandAccess(
      {
        guild: mockGuild,
        user: { id: plainUserId },
        member: nonAdminPlainMember
      } as any,
      PermissionsBitField.Flags.Administrator
    );
    expect(deniedPlainCmd).toBe(false);

    const plainSilReply = jest.fn().mockResolvedValue({});
    await (bot as any).handleSlashCommand({
      commandName: "sil",
      guild: mockGuild,
      user: { id: plainUserId },
      member: nonAdminPlainMember,
      options: { getInteger: jest.fn(() => 5) },
      reply: plainSilReply
    });
    expect(plainSilReply).toHaveBeenCalledTimes(1);
    expect(plainSilReply.mock.calls[0][0].flags).toContain(MessageFlags.Ephemeral);

    const whitelistBotReply = jest.fn().mockResolvedValue({});
    await (bot as any).handleSlashCommand({
      commandName: "bot",
      guild: mockGuild,
      user: { id: whitelistedUserId },
      member: nonAdminWhitelistMember,
      options: {
        getSubcommand: jest.fn(() => "durum"),
        getString: jest.fn(() => "kapat")
      },
      reply: whitelistBotReply
    });
    expect(whitelistBotReply).toHaveBeenCalledTimes(1);
    expect(whitelistBotReply.mock.calls[0][0].flags).toContain(MessageFlags.Ephemeral);
    expect((bot as any).config.botOfflineMode).toBe(false);
  });

  it("should allow whitelisted non-admin to use /rolver for safe roles but block privilege escalation", async () => {
    const bot = createBotWithMocks({ whitelistedUsers: [whitelistedUserId] });

    const safeRoleId = "444000000000000001";
    const dangerousRoleId = "444000000000000002";

    const safeRole: any = {
      id: safeRoleId,
      name: "Kayıt Yetkilisi",
      position: 5,
      managed: false,
      editable: true,
      permissions: new PermissionsBitField([PermissionsBitField.Flags.SendMessages])
    };

    const dangerousRole: any = {
      id: dangerousRoleId,
      name: "Yönetim",
      position: 5,
      managed: false,
      editable: true,
      permissions: new PermissionsBitField([PermissionsBitField.Flags.ManageGuild])
    };

    const whitelistMember: any = {
      id: whitelistedUserId,
      permissions: new PermissionsBitField([]),
      roles: {
        cache: new Collection<string, any>(),
        highest: {
          position: 10,
          comparePositionTo: (other: any) => 10 - (other?.position ?? 0)
        }
      }
    };

    const targetMember: any = {
      id: plainUserId,
      user: { id: plainUserId, tag: "Target#0001" },
      roles: { cache: new Collection<string, any>() }
    };

    const mockGuild: any = {
      id: guildId,
      ownerId: serverOwnerId,
      members: {
        me: {
          id: "999999999999999999",
          permissions: new PermissionsBitField([PermissionsBitField.Flags.ManageRoles])
        },
        cache: new Collection<string, any>([
          [whitelistedUserId, whitelistMember],
          [plainUserId, targetMember]
        ]),
        fetch: jest.fn(async (id: string) =>
          id === whitelistedUserId ? whitelistMember : targetMember
        )
      },
      roles: {
        cache: new Collection<string, any>([
          [safeRoleId, safeRole],
          [dangerousRoleId, dangerousRole]
        ])
      }
    };

    const safeResult = await bot.roleLimitManager.validateAssignment(
      mockGuild,
      whitelistedUserId,
      safeRoleId,
      plainUserId
    );
    expect(safeResult.ok).toBe(true);

    const dangerousResult = await bot.roleLimitManager.validateAssignment(
      mockGuild,
      whitelistedUserId,
      dangerousRoleId,
      plainUserId
    );
    expect(dangerousResult.ok).toBe(false);
  });

  it("should revert vanity URL, guild name/icon/banner changes made by a whitelisted user, strip roles, and revoke whitelist", async () => {
    const bot = createBotWithMocks({ whitelistedUsers: [whitelistedUserId] });

    const restPatchMock = jest.fn().mockResolvedValue({});
    const logSendMock = jest.fn().mockResolvedValue({});
    const removeRolesMock = jest.fn().mockResolvedValue(undefined);
    const addRoleMock = jest.fn().mockResolvedValue(undefined);
    const setNameMock = jest.fn().mockResolvedValue(undefined);
    const setIconMock = jest.fn().mockResolvedValue(undefined);
    const setBannerMock = jest.fn().mockResolvedValue(undefined);

    const adminRole = { id: "role_admin", editable: true };
    const fallbackRole = { id: fallbackRoleId, editable: true };

    const executorMember: any = {
      id: whitelistedUserId,
      user: { id: whitelistedUserId, tag: "Saldirgan#0001" },
      roles: {
        cache: new Collection<string, any>([
          [guildId, { id: guildId, editable: true }],
          ["role_admin", adminRole]
        ]),
        remove: removeRolesMock,
        add: addRoleMock
      }
    };

    const oldGuild: any = {
      id: guildId,
      ownerId: serverOwnerId,
      name: "Querencia",
      icon: "old_icon_hash",
      banner: "old_banner_hash",
      vanityURLCode: "querencia",
      iconURL: () => "https://cdn.discordapp.com/icons/1/old_icon_hash.png?size=1024",
      bannerURL: () => "https://cdn.discordapp.com/banners/1/old_banner_hash.png?size=1024"
    };

    const newGuild: any = {
      id: guildId,
      ownerId: serverOwnerId,
      name: "Hacked Server",
      icon: "new_icon_hash",
      banner: "new_banner_hash",
      vanityURLCode: "fakeurl",
      iconURL: () => null,
      client: {
        user: { id: "bot_id_1" },
        rest: { patch: restPatchMock }
      },
      fetchAuditLogs: jest.fn().mockResolvedValue({
        entries: new Collection<string, any>([
          [
            "audit_guild_1",
            {
              id: "audit_guild_1",
              executor: { id: whitelistedUserId },
              createdTimestamp: Date.now()
            }
          ]
        ])
      }),
      members: {
        fetch: jest.fn().mockResolvedValue(executorMember)
      },
      roles: {
        cache: new Collection<string, any>([[fallbackRoleId, fallbackRole]])
      },
      channels: {
        cache: new Collection<string, any>([
          [logChannelId, { id: logChannelId, send: logSendMock }]
        ])
      },
      setName: setNameMock,
      setIcon: setIconMock,
      setBanner: setBannerMock
    };

    const enforced = await bot.criticalGuard.handleGuildUpdate(oldGuild, newGuild);
    expect(enforced).toBe(true);
    expect(restPatchMock).toHaveBeenCalledWith(Routes.guildVanityUrl(guildId), {
      body: { code: "querencia" }
    });
    expect(setNameMock).toHaveBeenCalledWith("Querencia", expect.any(String));
    expect(setIconMock).toHaveBeenCalledWith(
      "https://cdn.discordapp.com/icons/1/old_icon_hash.png?size=1024",
      expect.any(String)
    );
    expect(setBannerMock).toHaveBeenCalledWith(
      "https://cdn.discordapp.com/banners/1/old_banner_hash.png?size=1024",
      expect.any(String)
    );
    expect((bot as any).config.whitelistedUsers).not.toContain(whitelistedUserId);
    expect(removeRolesMock).toHaveBeenCalledTimes(1);
    expect(addRoleMock).toHaveBeenCalledWith(fallbackRole, expect.any(String));
    expect(logSendMock).toHaveBeenCalledTimes(1);
    expect(logSendMock.mock.calls[0][0].flags).toContain(MessageFlags.IsComponentsV2);
    expect(logSendMock.mock.calls[0][0].embeds).toBeUndefined();
  });

  it("should kick unauthorized bot added by whitelisted user, delete unauthorized webhook, and exempt server/bot owner", async () => {
    const bot = createBotWithMocks({ whitelistedUsers: [whitelistedUserId] });

    const logSendMock = jest.fn().mockResolvedValue({});
    const removeRolesMock = jest.fn().mockResolvedValue(undefined);
    const kickBotMock = jest.fn().mockResolvedValue(undefined);
    const deleteWebhookMock = jest.fn().mockResolvedValue(undefined);

    const executorMember: any = {
      id: whitelistedUserId,
      user: { id: whitelistedUserId, tag: "Yetkili#0001" },
      roles: {
        cache: new Collection<string, any>([["role_admin", { id: "role_admin", editable: true }]]),
        remove: removeRolesMock,
        add: jest.fn().mockResolvedValue(undefined)
      }
    };

    const mockGuild: any = {
      id: guildId,
      ownerId: serverOwnerId,
      iconURL: () => null,
      client: { user: { id: "bot_id_1" }, rest: { patch: jest.fn() } },
      fetchAuditLogs: jest.fn(async ({ type }: any) => {
        if (type === 28) {
          return {
            entries: new Collection<string, any>([
              [
                "audit_bot_1",
                {
                  id: "audit_bot_1",
                  executor: { id: whitelistedUserId },
                  target: { id: "rogue_bot_1" },
                  targetId: "rogue_bot_1",
                  createdTimestamp: Date.now()
                }
              ]
            ])
          };
        }
        return {
          entries: new Collection<string, any>([
            [
              "audit_wh_1",
              {
                id: "audit_wh_1",
                executor: { id: whitelistedUserId },
                target: { id: "wh_1", channelId: "ch_1" },
                targetId: "wh_1",
                createdTimestamp: Date.now()
              }
            ]
          ])
        };
      }),
      members: {
        fetch: jest.fn().mockResolvedValue(executorMember)
      },
      roles: {
        cache: new Collection<string, any>()
      },
      channels: {
        cache: new Collection<string, any>([
          [logChannelId, { id: logChannelId, send: logSendMock }]
        ])
      }
    };

    const rogueBotMember: any = {
      id: "rogue_bot_1",
      user: { id: "rogue_bot_1", tag: "RogueBot#0000", bot: true },
      guild: mockGuild,
      kick: kickBotMock
    };

    const botBlocked = await bot.criticalGuard.handleBotAdd(rogueBotMember);
    expect(botBlocked).toBe(true);
    expect(kickBotMock).toHaveBeenCalledTimes(1);
    expect((bot as any).config.whitelistedUsers).not.toContain(whitelistedUserId);
    expect(removeRolesMock).toHaveBeenCalledTimes(1);

    const webhookChannel: any = {
      id: "ch_1",
      guild: mockGuild,
      fetchWebhooks: jest.fn().mockResolvedValue(
        new Collection<string, any>([
          ["wh_1", { id: "wh_1", name: "EvilHook", delete: deleteWebhookMock }]
        ])
      )
    };

    const webhookBlocked = await bot.criticalGuard.handleWebhooksUpdate(webhookChannel);
    expect(webhookBlocked).toBe(true);
    expect(deleteWebhookMock).toHaveBeenCalledTimes(1);
    expect(logSendMock).toHaveBeenCalledTimes(2);

    const ownerGuard = new VedoCriticalGuard({
      isBotOwner: (id) => id === botOwnerId,
      isWhitelistedUser: () => false,
      revokeWhitelistUser: async () => false,
      getLogChannelId: () => logChannelId,
      getFallbackRoleId: () => fallbackRoleId
    });

    const ownerGuildUpdateOld: any = {
      id: guildId,
      ownerId: serverOwnerId,
      name: "Querencia",
      icon: null,
      banner: null,
      vanityURLCode: "querencia"
    };
    const ownerGuildUpdateNew: any = {
      id: guildId,
      ownerId: serverOwnerId,
      name: "Querencia",
      icon: null,
      banner: null,
      vanityURLCode: "querenciapvp",
      client: { user: { id: "bot_id_1" }, rest: { patch: jest.fn() } },
      fetchAuditLogs: jest.fn().mockResolvedValue({
        entries: new Collection<string, any>([
          [
            "audit_owner_1",
            {
              id: "audit_owner_1",
              executor: { id: serverOwnerId },
              createdTimestamp: Date.now()
            }
          ]
        ])
      })
    };

    const ownerAllowed = await ownerGuard.handleGuildUpdate(ownerGuildUpdateOld, ownerGuildUpdateNew);
    expect(ownerAllowed).toBe(false);
    expect(ownerGuard.getProtectedVanityCode(guildId)).toBe("querenciapvp");
  });
});
