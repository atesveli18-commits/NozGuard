import fs from "fs";
import path from "path";
import { MessageFlags, PermissionsBitField } from "discord.js";
import { VedoGuardBot, IVedoGuardConfig } from "../src/vedo/VedoGuardBot";
import { VedoDatabase } from "../src/vedo/VedoDatabase";

const createTestConfig = (overrides: Partial<IVedoGuardConfig> = {}): IVedoGuardConfig => ({
  guildId: "1574831485385572422",
  botOwnerId: "791914260564672512",
  botOfflineMode: false,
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
  ...overrides
});

describe("VedoGuardBot Owner & Offline Control Unit Tests", () => {
  const createdBots: VedoGuardBot[] = [];

  afterEach(async () => {
    while (createdBots.length > 0) {
      const bot = createdBots.pop();
      if (bot) {
        await bot.client.destroy();
      }
    }
  });

  it("should validate single and comma-separated bot owner IDs accurately", () => {
    const singleOwnerBot = new VedoGuardBot(createTestConfig());
    createdBots.push(singleOwnerBot);

    expect(singleOwnerBot.isBotOwner("791914260564672512")).toBe(true);
    expect(singleOwnerBot.isBotOwner("111111111111111111")).toBe(false);

    const multiOwnerBot = new VedoGuardBot(
      createTestConfig({ botOwnerId: "791914260564672512, 222222222222222222" })
    );
    createdBots.push(multiOwnerBot);

    expect(multiOwnerBot.isBotOwner("791914260564672512")).toBe(true);
    expect(multiOwnerBot.isBotOwner("222222222222222222")).toBe(true);
    expect(multiOwnerBot.isBotOwner("333333333333333333")).toBe(false);

    const noOwnerBot = new VedoGuardBot(createTestConfig({ botOwnerId: undefined }));
    createdBots.push(noOwnerBot);

    expect(noOwnerBot.isBotOwner("791914260564672512")).toBe(false);
  });

  it("should build online Components V2 control panel with MediaGallery and enable offline button", async () => {
    const bot = new VedoGuardBot(createTestConfig({ botOfflineMode: false }));
    createdBots.push(bot);

    const container = await bot.getBotControlContainer();
    const reply = container.toReply();
    const containerJson = reply.components[0].toJSON() as any;
    const actionRow = containerJson.components.find((c: any) => c.type === 1);
    const mediaGallery = containerJson.components.find((c: any) => c.type === 12);

    expect(reply.flags).toContain(MessageFlags.IsComponentsV2);
    expect((reply as any).content).toBeUndefined();
    expect((reply as any).embeds).toBeUndefined();
    expect(reply.files).toBeDefined();
    expect(reply.files!.length).toBe(1);
    expect(reply.files![0].name).toBe("vedo-bot-panel.png");
    expect(containerJson.type).toBe(17);
    expect(mediaGallery).toBeDefined();
    expect(mediaGallery.items[0].media.url).toBe("attachment://vedo-bot-panel.png");

    const serialized = JSON.stringify(containerJson);
    expect(serialized).toContain("Çevrimiçi");
    expect(serialized).toContain("Made by Noz");
    expect(actionRow.components.map((btn: any) => btn.custom_id)).toEqual([
      "vedo_bot_offline_btn",
      "vedo_bot_online_btn",
      "vedo_bot_status_btn"
    ]);
    expect(actionRow.components[0].disabled).toBe(false);
    expect(actionRow.components[1].disabled).toBe(true);
    expect(actionRow.components[2].disabled).toBeUndefined();
  });

  it("should build offline Components V2 control panel and enable online button", async () => {
    const bot = new VedoGuardBot(createTestConfig({ botOfflineMode: true }));
    createdBots.push(bot);

    const container = await bot.getBotControlContainer();
    const reply = container.toReply();
    const containerJson = reply.components[0].toJSON() as any;
    const actionRow = containerJson.components.find((c: any) => c.type === 1);

    expect(reply.flags).toContain(MessageFlags.IsComponentsV2);
    expect((reply as any).content).toBeUndefined();
    expect((reply as any).embeds).toBeUndefined();
    expect(JSON.stringify(containerJson)).toContain("Çevrimdışı");
    expect(actionRow.components[0].disabled).toBe(true);
    expect(actionRow.components[1].disabled).toBe(false);
    expect(actionRow.components.every((btn: any) => String(btn.custom_id).startsWith("vedo_bot_"))).toBe(true);
  });

  it("should contain a valid JPEG bot avatar file at assets/bot-avatar.jpg", () => {
    const avatarPath = path.join(process.cwd(), "assets", "bot-avatar.jpg");
    expect(fs.existsSync(avatarPath)).toBe(true);

    const avatarBuffer = fs.readFileSync(avatarPath);
    expect(avatarBuffer.length).toBeGreaterThan(1000);
    expect(avatarBuffer[0]).toBe(0xff);
    expect(avatarBuffer[1]).toBe(0xd8);
    expect(avatarBuffer[2]).toBe(0xff);
  });

  it("should keep discord.js specifier synchronized between package.json and pnpm-lock.yaml", () => {
    const pkgJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf-8"));
    const lockYaml = fs.readFileSync(path.join(process.cwd(), "pnpm-lock.yaml"), "utf-8");
    const expectedSpecifier = pkgJson.dependencies["discord.js"];
    const escaped = expectedSpecifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`discord\\.js:\\s*\\r?\\n\\s*specifier:\\s*${escaped}`);

    expect(pattern.test(lockYaml)).toBe(true);
  });

  it("should configure botName as Querencia Bot in config.json", () => {
    const configJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), "config.json"), "utf-8"));
    expect(configJson.botName).toBe("Querencia Bot");
  });

  it("should resolve join leave channel accurately with permissions", async () => {
    const bot = new VedoGuardBot(createTestConfig({ joinLeaveChannelId: "999888777" }));
    createdBots.push(bot);

    const mockNoPermsChannel = {
      id: "999888777",
      send: jest.fn(),
      permissionsFor: jest.fn().mockReturnValue(new PermissionsBitField([]))
    };

    const mockGuildWithNoPerms: any = {
      channels: {
        cache: new Map([["999888777", mockNoPermsChannel]]),
        fetch: jest.fn()
      },
      members: {
        me: { id: "bot123" }
      }
    };

    const resolvedNoPerms = await bot.resolveJoinLeaveChannel(mockGuildWithNoPerms);
    expect(resolvedNoPerms).toBeNull();

    const mockPermsChannel = {
      id: "999888777",
      send: jest.fn(),
      permissionsFor: jest.fn().mockReturnValue(
        new PermissionsBitField([
          PermissionsBitField.Flags.ViewChannel,
          PermissionsBitField.Flags.SendMessages
        ])
      )
    };

    const mockGuildWithPerms: any = {
      channels: {
        cache: new Map([["999888777", mockPermsChannel]]),
        fetch: jest.fn()
      },
      members: {
        me: { id: "bot123" }
      }
    };

    const resolvedWithPerms = await bot.resolveJoinLeaveChannel(mockGuildWithPerms);
    expect(resolvedWithPerms).toBe(mockPermsChannel);

    const botNoChannel = new VedoGuardBot(createTestConfig({ joinLeaveChannelId: undefined }));
    createdBots.push(botNoChannel);
    const resolvedEmpty = await botNoChannel.resolveJoinLeaveChannel(mockGuildWithPerms);
    expect(resolvedEmpty).toBeNull();
  });

  it("should load persisted join leave settings from VedoDatabase", async () => {
    const bot = new VedoGuardBot(createTestConfig({ joinLeaveChannelId: undefined }));
    createdBots.push(bot);

    const spy = jest.spyOn(VedoDatabase, "getGuildSettings").mockResolvedValue({
      guildId: "1574831485385572422",
      joinLeaveChannelId: "1122334455"
    });

    await bot.loadPersistedSettings();
    expect((bot as any).config.joinLeaveChannelId).toBe("1122334455");

    spy.mockRestore();
  });
});
