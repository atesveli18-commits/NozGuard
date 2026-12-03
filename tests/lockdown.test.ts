import { Collection, MessageFlags, PermissionsBitField } from "discord.js";
import { VedoGuardBot, IVedoGuardConfig } from "../src/vedo/VedoGuardBot";
import { VedoLockdownManager } from "../src/vedo/VedoLockdownManager";
import { VedoDatabase } from "../src/vedo/VedoDatabase";

const createTestConfig = (overrides: Partial<IVedoGuardConfig> = {}): IVedoGuardConfig => ({
  guildId: "1574831485385572422",
  botOwnerId: "791914260564672512",
  botOfflineMode: false,
  logChannelId: "log_channel_1",
  registeredRoleId: "querencia_role_1",
  whitelistedUsers: ["wl_user_1"],
  whitelistedRoles: ["wl_role_1"],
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

const createChannelOverwrite = (allowBits: bigint[] = [], denyBits: bigint[] = []) => ({
  allow: new PermissionsBitField(allowBits),
  deny: new PermissionsBitField(denyBits)
});

const createMockChannel = (
  id: string,
  guildId: string,
  state: "neutral" | "allow" | "deny",
  options: { manageable?: boolean; isThread?: boolean } = {}
) => {
  const overwritesCache = new Collection<string, any>();
  if (state === "allow") {
    overwritesCache.set(guildId, createChannelOverwrite([PermissionsBitField.Flags.ViewChannel], []));
  } else if (state === "deny") {
    overwritesCache.set(guildId, createChannelOverwrite([], [PermissionsBitField.Flags.ViewChannel]));
  }

  const editMock = jest.fn().mockImplementation(async (_targetId: string, perms: Record<string, boolean | null>) => {
    if (perms.ViewChannel === false) {
      overwritesCache.set(guildId, createChannelOverwrite([], [PermissionsBitField.Flags.ViewChannel]));
    } else if (perms.ViewChannel === true) {
      overwritesCache.set(guildId, createChannelOverwrite([PermissionsBitField.Flags.ViewChannel], []));
    } else if (perms.ViewChannel === null) {
      overwritesCache.delete(guildId);
    }
  });

  return {
    id,
    manageable: options.manageable !== undefined ? options.manageable : true,
    isThread: () => Boolean(options.isThread),
    permissionOverwrites: {
      cache: overwritesCache,
      edit: editMock
    }
  };
};

describe("VedoLockdownManager & /kapat /aç Unit Tests", () => {
  const createdBots: VedoGuardBot[] = [];

  beforeEach(() => {
    jest.spyOn(VedoDatabase, "logAction").mockResolvedValue(undefined as any);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    while (createdBots.length > 0) {
      const bot = createdBots.pop();
      if (bot) {
        await bot.client.destroy();
      }
    }
  });

  it("should define /kapat and /aç slash commands with Administrator default permissions", () => {
    const bot = new VedoGuardBot(createTestConfig());
    createdBots.push(bot);

    const defs = bot.getSlashCommandDefinitions();
    const kapatDef = defs.find((d) => d.name === "kapat");
    const acDef = defs.find((d) => d.name === "aç");

    expect(kapatDef).toBeDefined();
    expect(acDef).toBeDefined();
    expect(kapatDef.default_member_permissions).toBe(
      PermissionsBitField.Flags.Administrator.toString()
    );
    expect(acDef.default_member_permissions).toBe(
      PermissionsBitField.Flags.Administrator.toString()
    );
  });

  it("should reject /kapat and /aç when invoked by unauthorized or whitelisted non-owner user", async () => {
    const bot = new VedoGuardBot(createTestConfig());
    createdBots.push(bot);

    const replyMock = jest.fn().mockResolvedValue(undefined);
    const mockInteraction: any = {
      commandName: "kapat",
      user: { id: "wl_user_1" },
      guild: { id: "1574831485385572422", ownerId: "server_owner_1" },
      reply: replyMock
    };

    await bot.handleServerLockCommand(mockInteraction, "kapat");

    expect(replyMock).toHaveBeenCalledTimes(1);
    const payload = replyMock.mock.calls[0][0];
    expect(payload.flags).toContain(MessageFlags.IsComponentsV2);
    expect(payload.flags).toContain(MessageFlags.Ephemeral);
    expect(payload.embeds).toBeUndefined();
    expect(JSON.stringify(payload.components[0].toJSON())).toContain("Yetkisiz İşlem");
  });

  it("should snapshot channels, hide open rooms, and strip all editable roles on /kapat", async () => {
    let persistedState: any = null;
    jest.spyOn(VedoDatabase, "getLockdownState").mockImplementation(async () => persistedState);
    jest.spyOn(VedoDatabase, "saveLockdownState").mockImplementation(async (_g, state) => {
      persistedState = state;
      return true;
    });

    const manager = new VedoLockdownManager({
      getQuerenciaRoleId: () => "querencia_role_1",
      getLogChannelId: () => ""
    });

    const guildId = "1574831485385572422";
    const chOpen = createMockChannel("ch_open", guildId, "neutral");
    const chAllow = createMockChannel("ch_allow", guildId, "allow");
    const chStaffHidden = createMockChannel("ch_staff", guildId, "deny");
    const chThread = createMockChannel("ch_thread", guildId, "neutral", { isThread: true });
    const chUnmanageable = createMockChannel("ch_locked_bot", guildId, "neutral", { manageable: false });

    const channelsCache = new Collection<string, any>([
      ["ch_open", chOpen],
      ["ch_allow", chAllow],
      ["ch_staff", chStaffHidden],
      ["ch_thread", chThread],
      ["ch_locked_bot", chUnmanageable]
    ]);

    const roleStaff = { id: "role_staff", name: "Staff", managed: false, editable: true };
    const roleMember = { id: "querencia_role_1", name: "Querencia", managed: false, editable: true };
    const roleBooster = { id: "role_boost", name: "Booster", managed: true, editable: false };
    const roleUpper = { id: "role_upper", name: "Upper", managed: false, editable: false };
    const roleEveryone = { id: guildId, name: "@everyone", managed: false, editable: false };

    const human1Remove = jest.fn().mockResolvedValue(undefined);
    const human2Remove = jest.fn().mockResolvedValue(undefined);
    const botRemove = jest.fn().mockResolvedValue(undefined);

    const membersCache = new Collection<string, any>([
      [
        "user_1",
        {
          id: "user_1",
          user: { bot: false },
          roles: {
            cache: new Collection<string, any>([
              [guildId, roleEveryone],
              ["role_staff", roleStaff],
              ["querencia_role_1", roleMember],
              ["role_boost", roleBooster],
              ["role_upper", roleUpper]
            ]),
            remove: human1Remove
          }
        }
      ],
      [
        "user_2",
        {
          id: "user_2",
          user: { bot: false },
          roles: {
            cache: new Collection<string, any>([[guildId, roleEveryone]]),
            remove: human2Remove
          }
        }
      ],
      [
        "bot_1",
        {
          id: "bot_1",
          user: { bot: true },
          roles: {
            cache: new Collection<string, any>([
              [guildId, roleEveryone],
              ["role_staff", roleStaff]
            ]),
            remove: botRemove
          }
        }
      ]
    ]);

    const mockGuild: any = {
      id: guildId,
      iconURL: () => null,
      channels: {
        cache: channelsCache,
        fetch: jest.fn().mockResolvedValue(channelsCache)
      },
      members: {
        cache: membersCache,
        fetch: jest.fn().mockResolvedValue(membersCache)
      },
      roles: {
        everyone: { permissions: new PermissionsBitField([PermissionsBitField.Flags.ViewChannel]) }
      }
    };

    const result = await manager.lockServer(mockGuild, "791914260564672512");

    expect(manager.isServerLocked(guildId)).toBe(true);
    expect(result.updatedChannels).toBe(3);
    expect(result.skippedChannels).toBe(1);
    expect(chOpen.permissionOverwrites.edit).toHaveBeenCalledWith(
      guildId,
      { ViewChannel: false },
      expect.any(Object)
    );
    expect(chAllow.permissionOverwrites.edit).toHaveBeenCalledWith(
      guildId,
      { ViewChannel: false },
      expect.any(Object)
    );
    expect(chStaffHidden.permissionOverwrites.edit).not.toHaveBeenCalled();

    expect(human1Remove).toHaveBeenCalledTimes(1);
    const removedCols = human1Remove.mock.calls[0][0];
    expect(removedCols.has("role_staff")).toBe(true);
    expect(removedCols.has("querencia_role_1")).toBe(true);
    expect(removedCols.has("role_boost")).toBe(false);
    expect(removedCols.has("role_upper")).toBe(false);
    expect(removedCols.has(guildId)).toBe(false);

    expect(human2Remove).not.toHaveBeenCalled();
    expect(botRemove).not.toHaveBeenCalled();
    expect(result.updatedMembers).toBe(1);
    expect(result.unchangedMembers).toBe(1);

    expect(persistedState.isLocked).toBe(true);
    expect(persistedState.channelSnapshots).toEqual(
      expect.arrayContaining([
        { channelId: "ch_open", viewChannelState: "neutral" },
        { channelId: "ch_allow", viewChannelState: "allow" },
        { channelId: "ch_staff", viewChannelState: "deny" }
      ])
    );

    await manager.lockServer(mockGuild, "791914260564672512");
    expect(persistedState.channelSnapshots).toEqual(
      expect.arrayContaining([
        { channelId: "ch_open", viewChannelState: "neutral" },
        { channelId: "ch_allow", viewChannelState: "allow" },
        { channelId: "ch_staff", viewChannelState: "deny" }
      ])
    );

    const container = await manager.buildResultContainer(mockGuild, "791914260564672512", result);
    const reply = container.toReply();
    expect(reply.flags).toContain(MessageFlags.IsComponentsV2);
    expect((reply as any).embeds).toBeUndefined();
    expect(JSON.stringify(reply.components[0].toJSON())).toContain("Made by Noz");
  });

  it("should restore channels to snapshot and assign Querencia role to non-bot members on /aç", async () => {
    const guildId = "1574831485385572422";
    let persistedState: any = {
      isLocked: true,
      lockedAt: Date.now() - 5000,
      lockedBy: "791914260564672512",
      channelSnapshots: [
        { channelId: "ch_open", viewChannelState: "neutral" },
        { channelId: "ch_allow", viewChannelState: "allow" },
        { channelId: "ch_staff", viewChannelState: "deny" }
      ]
    };

    jest.spyOn(VedoDatabase, "getLockdownState").mockImplementation(async () => persistedState);
    jest.spyOn(VedoDatabase, "saveLockdownState").mockImplementation(async (_g, state) => {
      persistedState = state;
      return true;
    });

    const manager = new VedoLockdownManager({
      getQuerenciaRoleId: () => undefined,
      getLogChannelId: () => ""
    });
    manager.loadState(guildId, persistedState);

    const chOpen = createMockChannel("ch_open", guildId, "deny");
    const chAllow = createMockChannel("ch_allow", guildId, "deny");
    const chStaffHidden = createMockChannel("ch_staff", guildId, "deny");

    const channelsCache = new Collection<string, any>([
      ["ch_open", chOpen],
      ["ch_allow", chAllow],
      ["ch_staff", chStaffHidden]
    ]);

    const querenciaRole = { id: "role_q_name", name: "Querencia", managed: false, editable: true };
    const rolesCache = new Collection<string, any>([
      [guildId, { id: guildId, name: "@everyone", managed: false, editable: false }],
      ["role_q_name", querenciaRole]
    ]);

    const human1Add = jest.fn().mockResolvedValue(undefined);
    const human2Add = jest.fn().mockResolvedValue(undefined);
    const botAdd = jest.fn().mockResolvedValue(undefined);

    const membersCache = new Collection<string, any>([
      [
        "user_1",
        {
          id: "user_1",
          user: { bot: false },
          roles: {
            cache: new Collection<string, any>([[guildId, { id: guildId }]]),
            add: human1Add
          }
        }
      ],
      [
        "user_2",
        {
          id: "user_2",
          user: { bot: false },
          roles: {
            cache: new Collection<string, any>([
              [guildId, { id: guildId }],
              ["role_q_name", querenciaRole]
            ]),
            add: human2Add
          }
        }
      ],
      [
        "bot_1",
        {
          id: "bot_1",
          user: { bot: true },
          roles: {
            cache: new Collection<string, any>([[guildId, { id: guildId }]]),
            add: botAdd
          }
        }
      ]
    ]);

    const mockGuild: any = {
      id: guildId,
      iconURL: () => null,
      channels: {
        cache: channelsCache,
        fetch: jest.fn().mockResolvedValue(channelsCache)
      },
      members: {
        cache: membersCache,
        fetch: jest.fn().mockResolvedValue(membersCache)
      },
      roles: {
        cache: rolesCache,
        everyone: { permissions: new PermissionsBitField([PermissionsBitField.Flags.ViewChannel]) }
      }
    };

    const result = await manager.unlockServer(mockGuild, "791914260564672512");

    expect(manager.isServerLocked(guildId)).toBe(false);
    expect(result.restoredFromSnapshot).toBe(true);
    expect(result.querenciaRoleId).toBe("role_q_name");
    expect(result.querenciaRoleAssignable).toBe(true);
    expect(result.updatedChannels).toBe(3);

    expect(chOpen.permissionOverwrites.edit).toHaveBeenCalledWith(
      guildId,
      { ViewChannel: null },
      expect.any(Object)
    );
    expect(chAllow.permissionOverwrites.edit).toHaveBeenCalledWith(
      guildId,
      { ViewChannel: true },
      expect.any(Object)
    );
    expect(chStaffHidden.permissionOverwrites.edit).not.toHaveBeenCalled();

    expect(human1Add).toHaveBeenCalledTimes(1);
    expect(human1Add.mock.calls[0][0].id).toBe("role_q_name");
    expect(human2Add).not.toHaveBeenCalled();
    expect(botAdd).not.toHaveBeenCalled();

    expect(result.updatedMembers).toBe(1);
    expect(result.unchangedMembers).toBe(1);
    expect(persistedState.isLocked).toBe(false);
    expect(persistedState.channelSnapshots).toEqual([]);
  });

  it("should prevent concurrent lockdown operations on the same guild", async () => {
    jest.spyOn(VedoDatabase, "getLockdownState").mockResolvedValue(null);
    jest.spyOn(VedoDatabase, "saveLockdownState").mockResolvedValue(true);

    const manager = new VedoLockdownManager({
      getQuerenciaRoleId: () => "querencia_role_1",
      getLogChannelId: () => ""
    });

    const guildId = "1574831485385572422";
    let resolveChannelsFetch!: (value: any) => void;
    const delayedFetch = new Promise((resolve) => {
      resolveChannelsFetch = resolve;
    });

    const mockGuild: any = {
      id: guildId,
      iconURL: () => null,
      channels: {
        cache: new Collection(),
        fetch: jest.fn().mockReturnValue(delayedFetch)
      },
      members: {
        cache: new Collection(),
        fetch: jest.fn().mockResolvedValue(new Collection())
      }
    };

    const firstOp = manager.lockServer(mockGuild, "791914260564672512");
    expect(manager.isProcessing(guildId)).toBe(true);

    await expect(manager.unlockServer(mockGuild, "791914260564672512")).rejects.toThrow(
      "zaten devam eden"
    );

    resolveChannelsFetch(new Collection());
    await firstOp;
    expect(manager.isProcessing(guildId)).toBe(false);
  });
});
