import mongoose, { Schema, Document, Model } from "mongoose";
import fs from "fs";
import path from "path";
import type { IVedoRoleGuardLimit } from "./VedoAuditGuard";

export interface IVedoGuardLog extends Document {
  executorId: string;
  actionType: string;
  targetId?: string;
  guildId: string;
  reason?: string;
  createdAt: Date;
}

const VedoGuardLogSchema: Schema = new Schema({
  executorId: { type: String, required: true, index: true },
  actionType: { type: String, required: true },
  targetId: { type: String },
  guildId: { type: String, required: true },
  reason: { type: String },
  createdAt: { type: Date, default: Date.now, expires: 604800 }
});

export const VedoGuardLogModel: Model<IVedoGuardLog> = mongoose.model<IVedoGuardLog>("VedoGuardLog", VedoGuardLogSchema);

export interface IVedoChannelPermissionSnapshot {
  channelId: string;
  viewChannelState: "allow" | "deny" | "neutral";
}

export interface IVedoLockdownState {
  isLocked: boolean;
  lockedAt?: number;
  lockedBy?: string;
  unlockedAt?: number;
  unlockedBy?: string;
  channelSnapshots: IVedoChannelPermissionSnapshot[];
}

export interface IVedoGuildSettings {
  guildId: string;
  joinLeaveChannelId?: string | null;
  roleLimits?: Record<string, IVedoRoleGuardLimit>;
  whitelistedUsers?: string[];
  whitelistedRoles?: string[];
  lockdownState?: IVedoLockdownState | null;
}

const VedoGuildSettingsSchema: Schema = new Schema({
  guildId: { type: String, required: true, unique: true },
  joinLeaveChannelId: { type: String, default: null },
  roleLimits: { type: Schema.Types.Mixed, default: {} },
  whitelistedUsers: { type: [String], default: undefined },
  whitelistedRoles: { type: [String], default: undefined },
  lockdownState: { type: Schema.Types.Mixed, default: null }
});

export const VedoGuildSettingsModel: Model<any> = mongoose.model("VedoGuildSettings", VedoGuildSettingsSchema);

export class VedoDatabase {
  public static isConnected: boolean = false;

  public static async getGuildSettings(guildId: string): Promise<IVedoGuildSettings | null> {
    if (!VedoDatabase.isConnected) {
      return null;
    }
    try {
      const doc = await VedoGuildSettingsModel.findOne({ guildId }).lean<IVedoGuildSettings>().exec();
      return doc || null;
    } catch (error) {
      console.error("[VedoGuard] Sunucu ayarları MongoDB'den okunamadı:", error);
      return null;
    }
  }

  public static async saveJoinLeaveChannel(guildId: string, channelId: string | null): Promise<boolean> {
    if (!VedoDatabase.isConnected) {
      return false;
    }
    try {
      await VedoGuildSettingsModel.findOneAndUpdate(
        { guildId },
        { $set: { joinLeaveChannelId: channelId } },
        { upsert: true }
      ).exec();
      return true;
    } catch (error) {
      console.error("[VedoGuard] Giriş-çıkış kanalı MongoDB'ye kaydedilemedi:", error);
      return false;
    }
  }

  public static async saveRoleLimits(
    guildId: string,
    roleLimits: Record<string, IVedoRoleGuardLimit>
  ): Promise<boolean> {
    if (!VedoDatabase.isConnected) {
      return false;
    }
    try {
      await VedoGuildSettingsModel.findOneAndUpdate(
        { guildId },
        { $set: { roleLimits } },
        { upsert: true }
      ).exec();
      return true;
    } catch (error) {
      console.error("[VedoGuard] Role özel guard limitleri MongoDB'ye kaydedilemedi:", error);
      return false;
    }
  }

  public static async saveWhitelist(
    guildId: string,
    whitelistedUsers: string[],
    whitelistedRoles: string[]
  ): Promise<boolean> {
    if (!VedoDatabase.isConnected) {
      return false;
    }
    try {
      await VedoGuildSettingsModel.findOneAndUpdate(
        { guildId },
        { $set: { whitelistedUsers, whitelistedRoles } },
        { upsert: true }
      ).exec();
      return true;
    } catch (error) {
      console.error("[VedoGuard] Whitelist MongoDB'ye kaydedilemedi:", error);
      return false;
    }
  }

  public static async getLockdownState(guildId: string): Promise<IVedoLockdownState | null> {
    if (VedoDatabase.isConnected) {
      try {
        const doc = await VedoGuildSettingsModel.findOne({ guildId }).lean<IVedoGuildSettings>().exec();
        return doc?.lockdownState || null;
      } catch (error) {
        console.error("[VedoGuard] Kilit durumu MongoDB'den okunamadı:", error);
      }
    }

    try {
      const stateFile = path.join(process.cwd(), "data", "lockdown-state.json");
      if (!fs.existsSync(stateFile)) {
        return null;
      }
      const raw = fs.readFileSync(stateFile, "utf-8");
      const parsed = JSON.parse(raw) as Record<string, IVedoLockdownState>;
      return parsed[guildId] || null;
    } catch {
      return null;
    }
  }

  public static async saveLockdownState(guildId: string, state: IVedoLockdownState): Promise<boolean> {
    let savedToMongo = false;
    if (VedoDatabase.isConnected) {
      try {
        await VedoGuildSettingsModel.findOneAndUpdate(
          { guildId },
          { $set: { lockdownState: state } },
          { upsert: true }
        ).exec();
        savedToMongo = true;
      } catch (error) {
        console.error("[VedoGuard] Kilit durumu MongoDB'ye kaydedilemedi:", error);
      }
    }

    try {
      const dataDir = path.join(process.cwd(), "data");
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
      const stateFile = path.join(dataDir, "lockdown-state.json");
      let allStates: Record<string, IVedoLockdownState> = {};
      if (fs.existsSync(stateFile)) {
        try {
          allStates = JSON.parse(fs.readFileSync(stateFile, "utf-8")) || {};
        } catch {
          allStates = {};
        }
      }
      allStates[guildId] = state;
      fs.writeFileSync(stateFile, JSON.stringify(allStates, null, 2), "utf-8");
      return savedToMongo || !VedoDatabase.isConnected;
    } catch {
      return savedToMongo;
    }
  }

  public static async connect(uri: string): Promise<void> {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 2500 });
      VedoDatabase.isConnected = true;
      console.log("[VedoGuard] MongoDB veritabanı bağlantısı başarıyla kuruldu.");
    } catch (error) {
      VedoDatabase.isConnected = false;
      console.warn("[VedoGuard] Yerel MongoDB servisi aktif değil. Bot yerel dosya depolama (JSON) modunda kesintisiz çalışmaya başladı.");
    }
  }

  public static async logAction(
    executorId: string,
    actionType: string,
    guildId: string,
    targetId?: string,
    reason?: string
  ): Promise<any> {
    if (VedoDatabase.isConnected) {
      return await VedoGuardLogModel.create({
        executorId,
        actionType,
        guildId,
        targetId,
        reason
      });
    }

    const logEntry = {
      executorId,
      actionType,
      guildId,
      targetId,
      reason,
      createdAt: new Date().toISOString()
    };

    try {
      const logsDir = path.join(process.cwd(), "data");
      if (!fs.existsSync(logsDir)) {
        fs.mkdirSync(logsDir, { recursive: true });
      }
      const logsFile = path.join(logsDir, "guard-logs.json");
      fs.appendFileSync(logsFile, JSON.stringify(logEntry) + "\n");
    } catch {}

    return logEntry;
  }
}
