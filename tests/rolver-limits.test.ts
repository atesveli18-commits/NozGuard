import {
  Client,
  Collection,
  GatewayIntentBits,
  MessageFlags,
  PermissionsBitField
} from "discord.js";
import { VedoAuditGuard, IVedoRoleGuardLimit } from "../src/vedo/VedoAuditGuard";
import { VedoDatabase } from "../src/vedo/VedoDatabase";
import { VedoGuardBot, IVedoGuardConfig } from "../src/vedo/VedoGuardBot";
import { VedoRoleLimitManager } from "../src/vedo/VedoRoleLimitManager";

describe("VedoRoleLimitManager & Role Guard Limits Tests", () => {
  const createdClients: Client[] = [];
  const createdManagers: VedoRoleLimitManager[] = [];

  beforeEach(() => {
    jest.spyOn(VedoDatabase, "logAction").mockResolvedValue(undefined as any);
  });

  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    for (const manager of createdManagers) {
      manager.clearAllSessions();
    }
    createdManagers.length = 0;
    while (createdClients.length > 0) {
      const client = createdClients.pop();
      if (client) {
        await client.destroy();
      }
    }
  });

  function createTestContext(options?: {
    actorId?: string;
    actorIsAdmin?: boolean;
    actorHighestPos?: number;
    roleId?: string;
    rolePos?: number;
    roleManaged?: boolean;
    roleEditable?: boolean;
    botHasManageRoles?: boolean;
    targetHasRole?: boolean;
    existingRoleLimit?: IVedoRoleGuardLimit;
    saveRoleLimitMock?: jest.Mock;
    logSendMock?: jest.Mock;
  }) {
    const client = new Client({ intents: [GatewayIntentBits.Guilds] });
    createdClients.push(client);

    const guildId = "1574831485385572422";
    const ownerId = "900000000000000001";
    const actorId = options?.actorId ?? "791914260564672512";
    const targetUserId = "800000000000000002";
    const roleId = options?.roleId ?? "500000000000000003";
    const logChannelId = "1574839308458664136";

    const roleObj: any = {
      id: roleId,
      name: "Moderatör",
      position: options?.rolePos ?? 10,
      managed: options?.roleManaged ?? false,
      editable: options?.roleEditable ?? true
    };

    const actorMember: any = {
      id: actorId,
      user: { id: actorId, tag: "Yetkili#0001" },
      permissions: new PermissionsBitField(
        options?.actorIsAdmin === false ? [] : [PermissionsBitField.Flags.Administrator]
      ),
      roles: {
        highest: {
          position: options?.actorHighestPos ?? 20,
          comparePositionTo: (other: any) =>
            (options?.actorHighestPos ?? 20) - (other?.position ?? 0)
        }
      }
    };

    const targetRolesCache = new Collection<string, any>();
    if (options?.targetHasRole) {
      targetRolesCache.set(roleId, roleObj);
    }

    const targetRolesAdd = jest.fn().mockResolvedValue(undefined);
    const targetMember: any = {
      id: targetUserId,
      user: { id: targetUserId, tag: "Aday#0002" },
      roles: {
        cache: targetRolesCache,
        add: targetRolesAdd
      }
    };

    const logSendMock = options?.logSendMock ?? jest.fn().mockResolvedValue({});
    const logChannel = {
      id: logChannelId,
      isTextBased: () => true,
      send: logSendMock
    };

    const membersMap = new Collection<string, any>([
      [actorId, actorMember],
      [targetUserId, targetMember]
    ]);

    const rolesMap = new Collection<string, any>([
      [guildId, { id: guildId, name: "@everyone", position: 0, managed: false, editable: false }],
      [roleId, roleObj]
    ]);

    const botMember: any = {
      id: "999999999999999999",
      permissions: new PermissionsBitField(
        options?.botHasManageRoles === false ? [] : [PermissionsBitField.Flags.ManageRoles]
      )
    };

    const mockGuild: any = {
      id: guildId,
      ownerId,
      iconURL: () => null,
      members: {
        me: botMember,
        cache: membersMap,
        fetch: jest.fn(async (id: string) => membersMap.get(id) || null)
      },
      roles: {
        cache: rolesMap,
        fetch: jest.fn(async (id: string) => rolesMap.get(id) || null)
      },
      channels: {
        cache: new Collection<string, any>([[logChannelId, logChannel]])
      }
    };

    client.guilds.cache.set(guildId, mockGuild);

    const savedLimitsMap = new Map<string, IVedoRoleGuardLimit>();
    if (options?.existingRoleLimit) {
      savedLimitsMap.set(roleId, options.existingRoleLimit);
    }

    const saveRoleLimitMock =
      options?.saveRoleLimitMock ??
      jest.fn(async (rId: string, rule: IVedoRoleGuardLimit) => {
        savedLimitsMap.set(rId, rule);
        return true;
      });

    const manager = new VedoRoleLimitManager(client, {
      getDefaultLimits: () => ({
        ban: 3,
        timeout: 3,
        channelDelete: 2,
        roleDelete: 2,
        windowSec: 10
      }),
      getRoleLimit: (rId: string) => savedLimitsMap.get(rId),
      saveRoleLimit: saveRoleLimitMock,
      getLogChannelId: () => logChannelId
    });
    createdManagers.push(manager);

    return {
      client,
      manager,
      mockGuild,
      actorId,
      targetUserId,
      roleId,
      roleObj,
      targetRolesAdd,
      saveRoleLimitMock,
      savedLimitsMap,
      logSendMock
    };
  }

  function extractSessionId(editReplyMock: jest.Mock): string {
    const payload = editReplyMock.mock.calls[0][0];
    const containerJson = payload.components[0].toJSON();
    const actionRow = containerJson.components.find((c: any) => c.type === 1);
    const customId: string = actionRow.components[0].custom_id;
    return customId.replace("vedo_rolver_modal_", "");
  }

  it("should validate modal integer inputs strictly", () => {
    const valid = VedoRoleLimitManager.parseModalValues({
      ban: "2",
      timeout: "4",
      channelDelete: "1",
      roleDelete: "1",
      windowSec: "30"
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.draft).toEqual({
        ban: 2,
        timeout: 4,
        channelDelete: 1,
        roleDelete: 1,
        windowSec: 30
      });
    }

    expect(
      VedoRoleLimitManager.parseModalValues({
        ban: "0",
        timeout: "3",
        channelDelete: "2",
        roleDelete: "2",
        windowSec: "10"
      }).ok
    ).toBe(false);

    expect(
      VedoRoleLimitManager.parseModalValues({
        ban: "-1",
        timeout: "3",
        channelDelete: "2",
        roleDelete: "2",
        windowSec: "10"
      }).ok
    ).toBe(false);

    expect(
      VedoRoleLimitManager.parseModalValues({
        ban: "abc",
        timeout: "3",
        channelDelete: "2",
        roleDelete: "2",
        windowSec: "10"
      }).ok
    ).toBe(false);

    expect(
      VedoRoleLimitManager.parseModalValues({
        ban: "1.5",
        timeout: "3",
        channelDelete: "2",
        roleDelete: "2",
        windowSec: "10"
      }).ok
    ).toBe(false);

    expect(
      VedoRoleLimitManager.parseModalValues({
        ban: "101",
        timeout: "3",
        channelDelete: "2",
        roleDelete: "2",
        windowSec: "10"
      }).ok
    ).toBe(false);

    expect(
      VedoRoleLimitManager.parseModalValues({
        ban: "2",
        timeout: "3",
        channelDelete: "2",
        roleDelete: "2",
        windowSec: "4"
      }).ok
    ).toBe(false);
  });

  it("should reject non-administrator, higher role, managed role, and uneditable role", async () => {
    const nonAdminCtx = createTestContext({ actorIsAdmin: false });
    const resNonAdmin = await nonAdminCtx.manager.validateAssignment(
      nonAdminCtx.mockGuild,
      nonAdminCtx.actorId,
      nonAdminCtx.roleId,
      nonAdminCtx.targetUserId
    );
    expect(resNonAdmin.ok).toBe(false);

    const equalHierarchyCtx = createTestContext({ actorHighestPos: 10, rolePos: 10 });
    const resHierarchy = await equalHierarchyCtx.manager.validateAssignment(
      equalHierarchyCtx.mockGuild,
      equalHierarchyCtx.actorId,
      equalHierarchyCtx.roleId,
      equalHierarchyCtx.targetUserId
    );
    expect(resHierarchy.ok).toBe(false);

    const ownerCtx = createTestContext({
      actorId: "900000000000000001",
      actorIsAdmin: false,
      actorHighestPos: 1,
      rolePos: 50,
      roleEditable: true
    });
    const resOwner = await ownerCtx.manager.validateAssignment(
      ownerCtx.mockGuild,
      ownerCtx.actorId,
      ownerCtx.roleId,
      ownerCtx.targetUserId
    );
    expect(resOwner.ok).toBe(true);

    const managedCtx = createTestContext({ roleManaged: true });
    const resManaged = await managedCtx.manager.validateAssignment(
      managedCtx.mockGuild,
      managedCtx.actorId,
      managedCtx.roleId,
      managedCtx.targetUserId
    );
    expect(resManaged.ok).toBe(false);

    const everyoneCtx = createTestContext();
    const resEveryone = await everyoneCtx.manager.validateAssignment(
      everyoneCtx.mockGuild,
      everyoneCtx.actorId,
      everyoneCtx.mockGuild.id,
      everyoneCtx.targetUserId
    );
    expect(resEveryone.ok).toBe(false);

    const uneditableCtx = createTestContext({ roleEditable: false });
    const resUneditable = await uneditableCtx.manager.validateAssignment(
      uneditableCtx.mockGuild,
      uneditableCtx.actorId,
      uneditableCtx.roleId,
      uneditableCtx.targetUserId
    );
    expect(resUneditable.ok).toBe(false);
  });

  it("should run full UI V2 /rolver -> modal -> confirm flow, assign role, save limits, and disable buttons", async () => {
    const ctx = createTestContext();
    const slashEditReply = jest.fn().mockResolvedValue({});
    const slashReply = jest.fn().mockResolvedValue({});

    const slashInteraction: any = {
      guild: ctx.mockGuild,
      user: { id: ctx.actorId, tag: "Yetkili#0001" },
      options: {
        getRole: jest.fn(() => ctx.roleObj),
        getUser: jest.fn(() => ({ id: ctx.targetUserId, tag: "Aday#0002" }))
      },
      deferReply: jest.fn().mockResolvedValue(undefined),
      editReply: slashEditReply,
      reply: slashReply
    };

    await ctx.manager.handleSlashCommand(slashInteraction);

    expect(slashEditReply).toHaveBeenCalledTimes(1);
    expect(ctx.targetRolesAdd).not.toHaveBeenCalled();

    const initialPayload = slashEditReply.mock.calls[0][0];
    expect(initialPayload.flags).toContain(MessageFlags.IsComponentsV2);
    expect(initialPayload.embeds).toBeUndefined();

    const initialJson = initialPayload.components[0].toJSON();
    expect(initialJson.type).toBe(17);
    const initialRow = initialJson.components.find((c: any) => c.type === 1);
    expect(initialRow.components.every((btn: any) => btn.disabled === false)).toBe(true);

    const sessionId = extractSessionId(slashEditReply);
    expect(ctx.manager.getSession(sessionId)).toBeDefined();

    const strangerReply = jest.fn().mockResolvedValue({});
    await ctx.manager.handleButtonInteraction({
      customId: `vedo_rolver_confirm_${sessionId}`,
      user: { id: "999999999999999888" },
      guild: ctx.mockGuild,
      reply: strangerReply
    } as any);
    expect(strangerReply).toHaveBeenCalledTimes(1);
    expect(strangerReply.mock.calls[0][0].flags).toContain(MessageFlags.Ephemeral);
    expect(ctx.targetRolesAdd).not.toHaveBeenCalled();

    const showModalMock = jest.fn().mockResolvedValue(undefined);
    await ctx.manager.handleButtonInteraction({
      customId: `vedo_rolver_modal_${sessionId}`,
      user: { id: ctx.actorId },
      guild: ctx.mockGuild,
      showModal: showModalMock
    } as any);
    expect(showModalMock).toHaveBeenCalledTimes(1);
    const modalJson = showModalMock.mock.calls[0][0].toJSON();
    expect(modalJson.custom_id).toBe(`vedo_rolver_limits_${sessionId}`);
    expect(modalJson.components.length).toBe(5);

    const modalFields: Record<string, string> = {
      vedo_rolver_field_ban: "1",
      vedo_rolver_field_timeout: "2",
      vedo_rolver_field_channel: "1",
      vedo_rolver_field_role: "1",
      vedo_rolver_field_window: "60"
    };
    const modalDeferUpdate = jest.fn().mockResolvedValue(undefined);
    const modalEditReply = jest.fn().mockResolvedValue({});
    await ctx.manager.handleModalSubmit({
      customId: `vedo_rolver_limits_${sessionId}`,
      user: { id: ctx.actorId },
      guild: ctx.mockGuild,
      fields: {
        getTextInputValue: jest.fn((id: string) => modalFields[id])
      },
      deferUpdate: modalDeferUpdate,
      editReply: modalEditReply
    } as any);

    expect(modalDeferUpdate).toHaveBeenCalledTimes(1);
    expect(modalEditReply).toHaveBeenCalledTimes(1);
    expect(ctx.manager.getSession(sessionId)?.draft).toEqual({
      ban: 1,
      timeout: 2,
      channelDelete: 1,
      roleDelete: 1,
      windowSec: 60
    });

    const confirmDeferUpdate = jest.fn().mockResolvedValue(undefined);
    const confirmEditReply = jest.fn().mockResolvedValue({});
    await ctx.manager.handleButtonInteraction({
      customId: `vedo_rolver_confirm_${sessionId}`,
      user: { id: ctx.actorId },
      guild: ctx.mockGuild,
      deferUpdate: confirmDeferUpdate,
      editReply: confirmEditReply,
      followUp: jest.fn().mockResolvedValue({})
    } as any);

    expect(ctx.targetRolesAdd).toHaveBeenCalledTimes(1);
    expect(ctx.targetRolesAdd.mock.calls[0][0].id).toBe(ctx.roleId);
    expect(ctx.saveRoleLimitMock).toHaveBeenCalledTimes(1);
    expect(ctx.savedLimitsMap.get(ctx.roleId)?.ban).toEqual({ limit: 1, windowMs: 60000 });
    expect(ctx.manager.getSession(sessionId)).toBeUndefined();
    expect(ctx.logSendMock).toHaveBeenCalledTimes(1);
    expect(ctx.logSendMock.mock.calls[0][0].flags).toContain(MessageFlags.IsComponentsV2);
    expect(ctx.logSendMock.mock.calls[0][0].embeds).toBeUndefined();

    const finalJson = confirmEditReply.mock.calls[0][0].components[0].toJSON();
    const finalRow = finalJson.components.find((c: any) => c.type === 1);
    expect(finalRow.components.every((btn: any) => btn.disabled === true)).toBe(true);
  });

  it("should reset draft on reset button, cancel cleanly without assigning role, and expire on timeout", async () => {
    const cancelCtx = createTestContext({
      existingRoleLimit: {
        ban: { limit: 1, windowMs: 30000 },
        timeout: { limit: 1, windowMs: 30000 },
        channelDelete: { limit: 1, windowMs: 30000 },
        roleDelete: { limit: 1, windowMs: 30000 }
      }
    });
    const slashEditReply = jest.fn().mockResolvedValue({});
    await cancelCtx.manager.handleSlashCommand({
      guild: cancelCtx.mockGuild,
      user: { id: cancelCtx.actorId, tag: "Yetkili#0001" },
      options: {
        getRole: jest.fn(() => cancelCtx.roleObj),
        getUser: jest.fn(() => ({ id: cancelCtx.targetUserId, tag: "Aday#0002" }))
      },
      deferReply: jest.fn().mockResolvedValue(undefined),
      editReply: slashEditReply
    } as any);

    const sessionId = extractSessionId(slashEditReply);
    expect(cancelCtx.manager.getSession(sessionId)?.hasExistingRoleLimit).toBe(true);

    const resetEditReply = jest.fn().mockResolvedValue({});
    await cancelCtx.manager.handleButtonInteraction({
      customId: `vedo_rolver_reset_${sessionId}`,
      user: { id: cancelCtx.actorId },
      guild: cancelCtx.mockGuild,
      deferUpdate: jest.fn().mockResolvedValue(undefined),
      editReply: resetEditReply
    } as any);
    expect(cancelCtx.manager.getSession(sessionId)?.draft).toEqual({
      ban: 3,
      timeout: 3,
      channelDelete: 2,
      roleDelete: 2,
      windowSec: 10
    });

    const cancelEditReply = jest.fn().mockResolvedValue({});
    await cancelCtx.manager.handleButtonInteraction({
      customId: `vedo_rolver_cancel_${sessionId}`,
      user: { id: cancelCtx.actorId },
      guild: cancelCtx.mockGuild,
      deferUpdate: jest.fn().mockResolvedValue(undefined),
      editReply: cancelEditReply
    } as any);

    expect(cancelCtx.targetRolesAdd).not.toHaveBeenCalled();
    expect(cancelCtx.saveRoleLimitMock).not.toHaveBeenCalled();
    expect(cancelCtx.manager.getSession(sessionId)).toBeUndefined();
    const cancelledRow = cancelEditReply.mock.calls[0][0].components[0]
      .toJSON()
      .components.find((c: any) => c.type === 1);
    expect(cancelledRow.components.every((btn: any) => btn.disabled === true)).toBe(true);

    jest.useFakeTimers();
    const timeoutCtx = createTestContext();
    const timeoutEditReply = jest.fn().mockResolvedValue({});
    await timeoutCtx.manager.handleSlashCommand({
      guild: timeoutCtx.mockGuild,
      user: { id: timeoutCtx.actorId, tag: "Yetkili#0001" },
      options: {
        getRole: jest.fn(() => timeoutCtx.roleObj),
        getUser: jest.fn(() => ({ id: timeoutCtx.targetUserId, tag: "Aday#0002" }))
      },
      deferReply: jest.fn().mockResolvedValue(undefined),
      editReply: timeoutEditReply
    } as any);

    const timeoutSessionId = extractSessionId(timeoutEditReply);
    expect(timeoutCtx.manager.getSession(timeoutSessionId)).toBeDefined();

    await jest.advanceTimersByTimeAsync(300000);

    expect(timeoutCtx.manager.getSession(timeoutSessionId)).toBeUndefined();
    expect(timeoutEditReply).toHaveBeenCalledTimes(2);
    const expiredRow = timeoutEditReply.mock.calls[1][0].components[0]
      .toJSON()
      .components.find((c: any) => c.type === 1);
    expect(expiredRow.components.every((btn: any) => btn.disabled === true)).toBe(true);
  });

  it("should resolve highest position role guard limit and enforce per-role limits in VedoAuditGuard", async () => {
    const lowRoleId = "111000000000000001";
    const highRoleId = "222000000000000002";

    const guard = new VedoAuditGuard([], [], "", "1574857531069567079", {
      [lowRoleId]: {
        ban: { limit: 1, windowMs: 20000 },
        timeout: { limit: 2, windowMs: 20000 },
        channelDelete: { limit: 1, windowMs: 20000 },
        roleDelete: { limit: 1, windowMs: 20000 }
      },
      [highRoleId]: {
        ban: { limit: 2, windowMs: 60000 },
        timeout: { limit: 4, windowMs: 60000 },
        channelDelete: { limit: 2, windowMs: 60000 },
        roleDelete: { limit: 2, windowMs: 60000 }
      }
    });

    const memberBothRoles: any = {
      id: "member_both",
      user: { tag: "Mod#0001", bot: false },
      guild: { ownerId: "owner_1" },
      roles: {
        cache: new Collection<string, any>([
          [lowRoleId, { id: lowRoleId, position: 5, editable: true }],
          [highRoleId, { id: highRoleId, position: 15, editable: true }]
        ])
      }
    };

    const resolvedHigh = guard.resolveEffectiveLimit(memberBothRoles, "ban", 3, 10000);
    expect(resolvedHigh).toEqual({ limit: 2, windowMs: 60000, roleId: highRoleId });

    const memberNoCustomRole: any = {
      id: "member_plain",
      roles: {
        cache: new Collection<string, any>([
          ["other_role", { id: "other_role", position: 10, editable: true }]
        ])
      }
    };
    const resolvedDefault = guard.resolveEffectiveLimit(memberNoCustomRole, "ban", 5, 10000);
    expect(resolvedDefault).toEqual({ limit: 5, windowMs: 10000 });

    const removeMock = jest.fn().mockResolvedValue(undefined);
    const addMock = jest.fn().mockResolvedValue(undefined);
    const executorMember: any = {
      id: "exec_1",
      user: { tag: "Exec#0001", bot: false },
      guild: { ownerId: "owner_1" },
      client: { user: { id: "bot_1" } },
      roles: {
        cache: new Collection<string, any>([
          [lowRoleId, { id: lowRoleId, position: 5, editable: true }]
        ]),
        remove: removeMock,
        add: addMock
      }
    };

    const mockGuild: any = {
      id: "guild_1",
      ownerId: "owner_1",
      client: { user: { id: "bot_1" } },
      iconURL: () => null,
      fetchAuditLogs: jest.fn().mockResolvedValue({
        entries: new Collection<string, any>([
          ["audit_1", { executor: { id: "exec_1" }, changes: [] }]
        ])
      }),
      members: {
        fetch: jest.fn().mockResolvedValue(executorMember)
      },
      roles: {
        cache: new Collection<string, any>([
          [lowRoleId, { id: lowRoleId, name: "TrialMod", editable: true }],
          ["1574857531069567079", { id: "1574857531069567079", editable: true }]
        ])
      },
      channels: {
        cache: new Collection<string, any>()
      }
    };

    await guard.trackAndEnforce(mockGuild, "ban", 3, 10000);
    expect(removeMock).not.toHaveBeenCalled();

    await guard.trackAndEnforce(mockGuild, "ban", 3, 10000);
    expect(removeMock).toHaveBeenCalledTimes(1);
    expect(addMock).toHaveBeenCalledTimes(1);
  });

  it("should render configured roleLimits inside /guard limitler container without embeds", async () => {
    const config: IVedoGuardConfig = {
      guildId: "1574831485385572422",
      logChannelId: "1574839308458664136",
      whitelistedUsers: [],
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
      roleLimits: {
        "555555555555555555": {
          ban: { limit: 1, windowMs: 30000 },
          timeout: { limit: 2, windowMs: 30000 },
          channelDelete: { limit: 1, windowMs: 30000 },
          roleDelete: { limit: 1, windowMs: 30000 }
        }
      }
    };

    const bot = new VedoGuardBot(config);
    createdClients.push(bot.client);

    const limitsContainer = await bot.getLimitsContainer();
    const reply = limitsContainer.toReply();
    expect(reply.flags).toContain(MessageFlags.IsComponentsV2);
    expect((reply as any).embeds).toBeUndefined();
    const serialized = JSON.stringify(reply.components[0].toJSON());
    expect(serialized).toContain("555555555555555555");
    expect(serialized).toContain("Role Özel Guard Limitleri");
  });
});
