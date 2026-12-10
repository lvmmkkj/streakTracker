/*
 * StreakTracker, a Vencord plugin
 * Copyright (c) 2026 lucas.vmm
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import "./styles.css";

import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import { showNotification } from "@api/Notifications";
import { definePluginSettings } from "@api/Settings";
import { classNameFactory } from "@utils/css";
import definePlugin, { OptionType } from "@utils/types";
import { RenderModalProps, User } from "@vencord/discord-types";
import { ChannelActionCreators, ChannelStore, Menu, Modal, openModal, RestAPI, UserStore, useState } from "@webpack/common";

export const AUTHOR = { name: "lucas.vmm", id: 418195992605884427n };

const KEY = "StreakTracker_v1";
const SENT = 1, RECEIVED = 2, BOTH = 3;
const cl = classNameFactory("vc-st-");

interface Data {
    /** userId -> "YYYY-MM-DD" -> bitmask (1 = you wrote, 2 = they wrote) */
    days: Record<string, Record<string, number>>;
    /** userId -> best streak ever */
    best: Record<string, number>;
    /** "YYYY-MM-DD" the warning was last sent */
    warned?: string;
}

let data: Data = { days: {}, best: {} };
let timer: ReturnType<typeof setInterval> | undefined;

const dayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const shift = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return dayKey(d);
};
const save = () => DataStore.set(KEY, data);

function mark(userId: string, date: Date, bit: number) {
    const k = dayKey(date);
    const u = (data.days[userId] ??= {});
    u[k] = (u[k] ?? 0) | bit;
    data.best[userId] = Math.max(data.best[userId] ?? 0, streak(userId).days);
}

export function streak(userId: string) {
    const u = data.days[userId] ?? {};
    const today = (u[shift(0)] ?? 0) === BOTH;
    let days = 0;
    for (let i = today ? 0 : 1; (u[shift(i)] ?? 0) === BOTH; i++) days++;
    return { days, today, atRisk: days > 0 && !today };
}

function prune() {
    const cutoff = shift(400);
    for (const u of Object.values(data.days))
        for (const k of Object.keys(u)) if (k < cutoff) delete u[k];
}

function dmRecipient(channelId: string) {
    const c = ChannelStore.getChannel(channelId);
    return c?.type === 1 ? c.recipients?.[0] : undefined;
}

async function scan(onProgress: (n: number, total: number) => void) {
    const me = UserStore.getCurrentUser().id;
    const dms = ((ChannelStore as any).getSortedPrivateChannels?.() ?? []).filter((c: any) => c.type === 1).slice(0, settings.store.scanLimit);
    for (let i = 0; i < dms.length; i++) {
        onProgress(i, dms.length);
        const other = dms[i].recipients?.[0];
        if (!other) continue;
        const res = await RestAPI.get({ url: `/channels/${dms[i].id}/messages`, query: { limit: 100 } }).catch(() => null);
        for (const m of (res?.body ?? []) as any[]) mark(other, new Date(m.timestamp), m.author.id === me ? SENT : RECEIVED);
        await new Promise(r => setTimeout(r, 700));
    }
    prune();
    await save();
    onProgress(dms.length, dms.length);
}

function checkWarnings() {
    const now = new Date();
    if (!settings.store.warn || now.getHours() < settings.store.warnHour || data.warned === dayKey()) return;
    const risky = Object.keys(data.days).map(id => [id, streak(id)] as const).filter(([, s]) => s.atRisk && s.days >= 3);
    if (!risky.length) return;
    data.warned = dayKey();
    void save();
    const names = risky.map(([id, s]) => `${UserStore.getUser(id)?.globalName ?? UserStore.getUser(id)?.username ?? "someone"} (${s.days}🔥)`);
    void showNotification({
        title: "🔥 Streaks about to end",
        body: `Talk today to keep them: ${names.join(", ")}`,
        onClick: () => openStreaks()
    });
}

function StreaksModal({ modalProps }: { modalProps: RenderModalProps; }) {
    const [progress, setProgress] = useState("");
    const rows = Object.keys(data.days)
        .map(id => ({ id, user: UserStore.getUser(id) as User | undefined, s: streak(id), best: data.best[id] ?? 0 }))
        .filter(r => r.user && (r.s.days > 0 || r.best > 1))
        .sort((a, b) => b.s.days - a.s.days || b.best - a.best);

    return (
        <Modal {...modalProps} size="md" title="Streaks" subtitle="A day counts when you and your friend both sent a DM."
            actions={[
                {
                    text: progress || "Scan recent DMs", variant: "secondary", disabled: !!progress && !progress.startsWith("Done"),
                    onClick: () => void scan((n, t) => setProgress(n < t ? `Scanning ${n + 1}/${t}...` : "Done!"))
                },
                { text: "Close", variant: "primary", onClick: modalProps.onClose }
            ]}>
            <div className={cl("content")}>
                {!rows.length && <p className={cl("note")}>No streaks yet. Click "Scan recent DMs" to look at your recent chats.</p>}
                {rows.map(({ id, user, s, best }) => (
                    <div key={id} className={cl("item")}>
                        <img className={cl("avatar")} src={user!.getAvatarURL(undefined, 64)} alt="" />
                        <div className={cl("body")}>
                            <span>{user!.globalName ?? user!.username}</span>
                            <span className={cl("sub")}>
                                {s.atRisk ? "⚠️ Talk today to keep it!" : s.today ? "✅ Done for today" : "No streak right now"} · Best: {best} days
                            </span>
                        </div>
                        <span className={cl("big")}>{s.days}🔥</span>
                        <button className={cl("btn")} onClick={() => { modalProps.onClose(); ChannelActionCreators.openPrivateChannel(id); }}>Chat</button>
                    </div>
                ))}
            </div>
        </Modal>
    );
}

export const openStreaks = () => openModal(props => <StreaksModal modalProps={props} />);

const userMenu: NavContextMenuPatchCallback = (children, { user }: { user?: User; }) => {
    if (!user || user.id === UserStore.getCurrentUser()?.id || !data.days[user.id]) return;
    const s = streak(user.id);
    children.push(<Menu.MenuItem id="vc-st-item" label={`🔥 Streak: ${s.days} day${s.days === 1 ? "" : "s"}${s.atRisk ? " (talk today!)" : ""}`} action={openStreaks} />);
};

const settings = definePluginSettings({
    warn: {
        type: OptionType.BOOLEAN,
        description: "Warn me when a streak of 3+ days is about to end",
        default: true
    },
    warnHour: {
        type: OptionType.NUMBER,
        description: "Hour of the day to send that warning (0-23)",
        default: 20
    },
    scanLimit: {
        type: OptionType.NUMBER,
        description: "How many recent DMs \"Scan recent DMs\" looks at",
        default: 30
    }
});

export default definePlugin({
    name: "StreakTracker",
    description: "Counts how many days in a row you and each friend talked in DMs, warns you before a streak ends. Right-click a friend or use /streaks.",
    tags: ["Friends", "Fun"],
    authors: [AUTHOR],
    searchTerms: ["streak", "fire", "days", "friends", "dm", "snap"],
    settings,

    contextMenus: { "user-context": userMenu },
    toolboxActions: { "Streaks": openStreaks },
    commands: [{
        name: "streaks",
        description: "See your DM streaks with friends",
        execute: () => { openStreaks(); }
    }],

    flux: {
        MESSAGE_CREATE({ message, optimistic }: { message: any; optimistic: boolean; }) {
            if (optimistic || !message?.channel_id) return;
            const other = dmRecipient(message.channel_id);
            if (!other) return;
            const me = UserStore.getCurrentUser()?.id;
            mark(other, new Date(), message.author?.id === me ? SENT : RECEIVED);
            void save();
        }
    },

    async start() {
        data = (await DataStore.get<Data>(KEY)) ?? { days: {}, best: {} };
        timer = setInterval(checkWarnings, 5 * 60_000);
        setTimeout(checkWarnings, 30_000);
    },

    stop() {
        clearInterval(timer);
    }
});
