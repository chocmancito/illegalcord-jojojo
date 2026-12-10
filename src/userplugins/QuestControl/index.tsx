/*
 * Vencord, a Discord client mod
 * Copyright (c) 2026 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { isPluginEnabled, plugins } from "@api/PluginManager";
import { definePluginSettings, Settings } from "@api/Settings";
import definePlugin, { OptionType, StartAt } from "@utils/types";
import type { Quest, QuestTask } from "@vencord/discord-types";
import { createRoot, QuestStore, React } from "@webpack/common";

const QUEST_PAGE = "/quest-home";
const STYLE_ID = "questcontrol-style";
const CONTAINER_ID = "questcontrol-root";

// Questify shaves this many seconds off video quests when "Complete Video Quests Quicker" is on.
const VIDEO_QUEST_LEEWAY = 24;

interface QuestifyEntry {
    questId: string;
    questName: string;
    task: QuestTask;
    status: "queued" | "running" | string;
    progress: number | null;
}

interface QuestifyButtonProps {
    text?: string;
    onClick?: () => void | Promise<void>;
}

interface QuestifyProgress {
    percentComplete: number;
    percentCompleteText?: string;
}

interface QuestifyApi {
    getQuestButtonProps(args: { quest: Quest; }): QuestifyButtonProps | null;
    getActiveAutoCompletes(): readonly QuestifyEntry[];
    getQuestPanelPercentComplete(args: { quest: Quest; percentCompleteText?: string; }): QuestifyProgress | null;
    stopQuestAutoComplete(questOrId: Quest | string, options?: Record<string, unknown>): boolean;
    rerenderQuests(): void;
}

interface Row {
    quest: Quest;
    props: QuestifyButtonProps;
    entry: QuestifyEntry | null;
    percent: number | null;
    target: number | null;
}

interface QuestifyFailure {
    event: string;
    questId?: string;
    message: string;
    detail: string;
    at: number;
}

// Populated by listening to Questify's own console logs, so the panel can explain a failed run.
const questFailures = new Map<string, QuestifyFailure>();

function describeError(value: unknown): string {
    if (typeof value === "string") return value;
    if (value == null) return "";

    try {
        return JSON.stringify(value, (_key, item) =>
            item instanceof Error ? { name: item.name, message: item.message } : item
        );
    } catch {
        return String(value);
    }
}

function readQuestifyFailure(args: unknown[]): QuestifyFailure | null {
    const text = args.filter((arg): arg is string => typeof arg === "string").join(" ");
    const match = /\[(AUTO_COMPLETE_[A-Z_]+)\]/.exec(text);

    if (!match || !/FAIL|ERROR/.test(match[1])) return null;

    const event = match[1];
    const payload = args.find((arg): arg is Record<string, any> =>
        arg != null && typeof arg === "object" && ("questId" in arg || "appId" in arg)
    );
    const questId = typeof payload?.questId === "string" ? payload.questId : undefined;
    const rawError = payload?.error ?? payload?.reason ?? payload?.message;
    const detail = payload ? describeError(payload) : "";

    return {
        event,
        questId,
        message: describeError(rawError) || event,
        detail,
        at: Date.now(),
    };
}

let uninstallLogCapture: (() => void) | null = null;

function installLogCapture() {
    if (uninstallLogCapture) return;

    const originalError = console.error;
    const originalWarn = console.warn;

    const wrap = (original: (...args: any[]) => void) => (...args: any[]) => {
        try {
            const failure = readQuestifyFailure(args);

            if (failure) {
                if (failure.questId) {
                    questFailures.set(failure.questId, failure);
                }

                // Plain JSON so the line stays readable in Discord's log file.
                original.call(console, `[QuestControl] questify-failure ${JSON.stringify({
                    event: failure.event,
                    questId: failure.questId,
                    message: failure.message,
                    detail: failure.detail,
                })}`);
            }
        } catch { /* never break logging */ }

        original.apply(console, args);
    };

    const errorWrapper = wrap(originalError);
    const warnWrapper = wrap(originalWarn);

    console.error = errorWrapper;
    console.warn = warnWrapper;

    uninstallLogCapture = () => {
        if (console.error === errorWrapper) console.error = originalError;
        if (console.warn === warnWrapper) console.warn = originalWarn;

        uninstallLogCapture = null;
    };
}

const settings = definePluginSettings({
    corner: {
        type: OptionType.SELECT,
        description: "Where to place the Quest Control button",
        default: "top-right",
        options: [
            { label: "Top right", value: "top-right" },
            { label: "Top left", value: "top-left" },
            { label: "Bottom right", value: "bottom-right" },
            { label: "Bottom left", value: "bottom-left" },
        ],
    },
    showArtwork: {
        type: OptionType.BOOLEAN,
        description: "Show the quest artwork and reward on each card",
        default: true,
    },
});

function getQuestify(): QuestifyApi | null {
    const questify = (plugins as unknown as Record<string, QuestifyApi | undefined>).Questify;

    return questify && typeof questify.getQuestButtonProps === "function" ? questify : null;
}

function stopEntry(questify: QuestifyApi | null, questId: string) {
    questify?.stopQuestAutoComplete(questId, { manual: true, preserveResume: false, terminalHeartbeat: true });
    questify?.rerenderQuests();
}

let startGeneration = 0;

async function startAll(rows: Row[]) {
    const generation = ++startGeneration;

    for (const row of rows) {
        if (generation !== startGeneration) return;
        if (row.entry) continue;

        try {
            await row.props.onClick?.();
        } catch (error) {
            console.error("[QuestControl] failed to start a quest", error);
        }

        // Small gap so we do not fire a dozen enrollments at once.
        await new Promise(resolve => setTimeout(resolve, 400));
    }
}

function pauseAll(entries: readonly QuestifyEntry[], questify: QuestifyApi | null) {
    // Cancels a Start all run that is still going through the list.
    startGeneration++;

    for (const entry of entries) {
        stopEntry(questify, entry.questId);
    }
}

function useTick(active: boolean) {
    const [, bump] = React.useReducer((n: number) => n + 1, 0);

    React.useEffect(() => {
        if (!active) return;

        const id = setInterval(bump, 1000);
        return () => clearInterval(id);
    }, [active]);
}

function useIsQuestPage(): boolean {
    const [onQuestPage, setOnQuestPage] = React.useState(() => location.pathname === QUEST_PAGE);

    React.useEffect(() => {
        const id = setInterval(() => setOnQuestPage(location.pathname === QUEST_PAGE), 500);
        return () => clearInterval(id);
    }, []);

    return onQuestPage;
}

/* ------------------------------------------------------------------ */
/* Quest presentation helpers                                          */
/* ------------------------------------------------------------------ */

function absoluteAsset(url?: string | null): string | undefined {
    if (!url) return undefined;

    return /^https?:\/\//i.test(url) ? url : `https://cdn.discordapp.com${url.startsWith("/") ? "" : "/"}${url}`;
}

function formatDuration(seconds: number): string {
    const total = Math.max(0, Math.floor(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;

    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m ${secs}s`;

    return `${secs}s`;
}

function formatTimeLeft(expiresAt?: string): string | null {
    if (!expiresAt) return null;

    const diff = new Date(expiresAt).getTime() - Date.now();
    if (!Number.isFinite(diff) || diff <= 0) return "Expired";

    const totalMinutes = Math.floor(diff / 60000);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;

    if (days > 0) return `${days}d ${hours}h left`;
    if (hours > 0) return `${hours}h ${minutes}m left`;

    return `${Math.max(1, minutes)}m left`;
}

function isTimeBasedTask(task: QuestTask | null): boolean {
    if (!task) return false;

    return !task.type.startsWith("ACHIEVEMENT");
}

function getQuestTask(quest: Quest, entry: QuestifyEntry | null): QuestTask | null {
    if (entry?.task) return entry.task;

    const tasks = Object.values(quest.config.taskConfigV2?.tasks ?? {});

    return tasks[0] ?? null;
}

function getDisplayTarget(task: QuestTask | null, quicker: boolean): number | null {
    if (!task || typeof task.target !== "number") return null;

    const isVideo = task.type === "WATCH_VIDEO" || task.type === "WATCH_VIDEO_ON_MOBILE";

    return Math.max(0, task.target - (isVideo && quicker ? VIDEO_QUEST_LEEWAY : 0));
}

interface RewardInfo {
    name: string;
    icon?: string;
}

function getRewardInfo(quest: Quest): RewardInfo {
    const reward = quest.config.rewardsConfig?.rewards?.[0] as (Record<string, any> | undefined);
    const fallbackIcon = absoluteAsset(quest.config.assets?.gameTile) ?? absoluteAsset(quest.config.assets?.logotype);

    if (!reward) return { name: "Reward", icon: fallbackIcon };

    if (typeof reward.orbQuantity === "number" && reward.orbQuantity > 0) {
        return { name: `${reward.orbQuantity} Orbs`, icon: fallbackIcon };
    }

    return {
        name: reward.messages?.name ?? "Reward",
        icon: absoluteAsset(reward.asset) ?? fallbackIcon,
    };
}

function hexToRgba(hex: string | undefined, alpha: number): string {
    const match = /^#?([0-9a-f]{6})$/i.exec(hex ?? "");
    if (!match) return `rgba(88, 101, 242, ${alpha})`;

    const value = parseInt(match[1], 16);

    return `rgba(${(value >> 16) & 0xff}, ${(value >> 8) & 0xff}, ${value & 0xff}, ${alpha})`;
}

/* ------------------------------------------------------------------ */
/* UI                                                                  */
/* ------------------------------------------------------------------ */

function QuestIcon({ size = 16 }: { size?: number; }) {
    return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <circle cx="12" cy="12" r="3.5" />
            <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" />
        </svg>
    );
}

function SetupHint() {
    return (
        <div className="qc-note">
            <div className="qc-note-title">Questify needs a quick setup</div>
            <ol>
                <li>Enable <b>Questify</b> in Plugins.</li>
                <li>Open its settings and turn on <b>Allow changing dangerous settings</b>.</li>
                <li>Under <b>Auto-complete specific Quest types</b>, pick at least one type.</li>
                <li>Reload Discord (<b>Ctrl+R</b>) if you just changed those settings.</li>
            </ol>
            <div className="qc-note-warn">
                Automating quests is against Discord's ToS and can suspend your quest access.
            </div>
        </div>
    );
}

function QuestCard({ row, questify, showArtwork }: { row: Row; questify: QuestifyApi | null; showArtwork: boolean; }) {
    const { quest, props, entry, percent, target } = row;
    const config = quest.config;
    const running = entry != null;
    const queued = entry?.status === "queued";

    const accent = config.colors?.primary ?? "#5865f2";
    const accentSoft = hexToRgba(accent, 0.18);

    const hero = absoluteAsset(config.assets?.hero) ?? absoluteAsset(config.assets?.gameTile);
    const gameTile = absoluteAsset(config.assets?.gameTile);
    const reward = getRewardInfo(quest);
    const timeLeft = formatTimeLeft(config.expiresAt);

    const ratio = percent == null ? 0 : Math.max(0, Math.min(1, percent));
    const percentText = `${Math.round(ratio * 100)}%`;

    let progressText = percentText;
    if (isTimeBasedTask(getQuestTask(quest, entry)) && target) {
        progressText = `${formatDuration(ratio * target)} / ${formatDuration(target)}`;
    }

    const title = config.messages?.gameTitle || config.messages?.questName || "Quest";
    const subtitle = config.messages?.questName && config.messages.questName !== title
        ? config.messages.questName
        : null;

    const statusText = props.text ?? (queued ? "Queued" : running ? "Running" : null);
    const enrolled = Boolean(quest.userStatus?.enrolledAt);
    const actionLabel = running
        ? (queued ? "Cancel" : "Stop")
        : enrolled
            ? (/^complete now/i.test(props.text ?? "") ? "Complete" : "Resume")
            : "Start";
    const actionIcon = running ? "■" : "▶";
    const failure = questFailures.get(quest.id);
    const showFailure = failure != null && Date.now() - failure.at < 120_000;

    return (
        <div className={`qc-card${running ? " qc-card-running" : ""}`} style={{ ["--qc-accent" as any]: accent, ["--qc-accent-soft" as any]: accentSoft }}>
            {showArtwork && (
                <div className="qc-hero">
                    {hero && (
                        <img
                            className="qc-hero-img"
                            src={hero}
                            alt=""
                            loading="lazy"
                            draggable={false}
                            onError={event => { event.currentTarget.style.display = "none"; }}
                        />
                    )}
                    <div className="qc-hero-shade" />
                    {timeLeft && <span className="qc-hero-time">{timeLeft}</span>}
                    <div className="qc-hero-text">
                        <div className="qc-hero-title" title={title}>{title}</div>
                        {subtitle && <div className="qc-hero-sub" title={subtitle}>{subtitle}</div>}
                    </div>
                </div>
            )}

            <div className="qc-card-body">
                <div className="qc-reward">
                    {reward.icon && (
                        <img
                            className="qc-reward-icon"
                            src={reward.icon}
                            alt=""
                            loading="lazy"
                            draggable={false}
                            onError={event => { event.currentTarget.style.display = "none"; }}
                        />
                    )}
                    <span className="qc-reward-name" title={reward.name}>{reward.name}</span>
                    {!showArtwork && timeLeft && <span className="qc-reward-time">{timeLeft}</span>}
                </div>

                <div className="qc-progress-row">
                    <span>{progressText}</span>
                    <span className="qc-progress-percent">{percentText}</span>
                </div>
                <div className="qc-bar">
                    <div className="qc-bar-fill" style={{ width: `${ratio * 100}%` }} />
                </div>

                {statusText && (
                    <div className="qc-status">
                        {running && <span className="qc-dot" />}
                        {statusText}
                    </div>
                )}

                {showFailure && (
                    <div className="qc-error" title={failure.detail || failure.message}>
                        Questify error: {failure.message}
                    </div>
                )}

                <button
                    className={`qc-action${running ? " qc-pause" : " qc-start"}`}
                    onClick={() => running
                        ? stopEntry(questify, quest.id)
                        : void props.onClick?.()
                    }
                >
                    <span className="qc-action-icon">{actionIcon}</span> {actionLabel}
                </button>
            </div>
        </div>
    );
}

function QuestControl() {
    const onQuestPage = useIsQuestPage();
    const [open, setOpen] = React.useState(false);

    useTick(onQuestPage);

    if (!onQuestPage) return null;

    const questify = getQuestify();
    const questifyEnabled = isPluginEnabled("Questify");
    const questifySettings = (Settings.plugins as unknown as Record<string, {
        allowChangingDangerousSettings?: boolean;
        autoCompleteQuestTypes?: Record<string, boolean>;
        completeVideoQuestsQuicker?: boolean;
    }>).Questify ?? {};
    const hasTypes = Object.values(questifySettings.autoCompleteQuestTypes ?? {}).some(Boolean);
    const isConfigured = questifySettings.allowChangingDangerousSettings === true && hasTypes;

    let entries: readonly QuestifyEntry[] = [];
    let rows: Row[] = [];

    if (questify && questifyEnabled) {
        try {
            entries = questify.getActiveAutoCompletes() ?? [];
            rows = Array.from(QuestStore?.quests?.values() ?? [])
                .map(quest => {
                    try {
                        const props = questify.getQuestButtonProps({ quest });
                        if (!props) return null;

                        const entry = entries.find(item => item.questId === quest.id) ?? null;

                        // A running quest is no longer in the failed state.
                        if (entry) questFailures.delete(quest.id);

                        const task = getQuestTask(quest, entry);
                        const percent = typeof questify.getQuestPanelPercentComplete === "function"
                            ? questify.getQuestPanelPercentComplete({ quest })?.percentComplete ?? null
                            : null;

                        return {
                            quest,
                            props,
                            entry,
                            percent,
                            target: getDisplayTarget(task, questifySettings.completeVideoQuestsQuicker === true),
                        } satisfies Row;
                    } catch (error) {
                        console.error("[QuestControl] could not read a quest", quest?.id, error);
                        return null;
                    }
                })
                .filter((row): row is Row => row !== null)
                .sort((a, b) => Number(Boolean(b.entry)) - Number(Boolean(a.entry)));
        } catch (error) {
            console.error("[QuestControl] could not read Questify state", error);
        }
    }

    const canStartAny = rows.some(row => !row.entry);

    return (
        <div className={`qc-root qc-${settings.store.corner}`}>
            <button
                className={`qc-fab${entries.length ? " qc-active" : ""}`}
                onClick={() => setOpen(value => !value)}
                title="Quest Control"
            >
                <QuestIcon />
                <span className="qc-fab-label">Quests</span>
                {entries.length > 0 && <span className="qc-badge">{entries.length}</span>}
            </button>

            {open && (
                <div className="qc-panel">
                    <div className="qc-head">
                        <div className="qc-head-left">
                            <QuestIcon size={18} />
                            <span className="qc-title">Quests</span>
                            {entries.length > 0 && <span className="qc-count">{entries.length}</span>}
                        </div>
                        <div className="qc-head-actions">
                            <button
                                className="qc-chip qc-chip-primary"
                                disabled={!canStartAny}
                                onClick={() => void startAll(rows)}
                            >
                                Start all
                            </button>
                            <button
                                className="qc-chip"
                                disabled={entries.length === 0}
                                onClick={() => pauseAll(entries, questify)}
                            >
                                Pause all
                            </button>
                        </div>
                    </div>

                    {!questifyEnabled
                        ? <div className="qc-empty">Questify is disabled. Enable it in Plugins.</div>
                        : !isConfigured
                            ? <SetupHint />
                            : rows.length === 0
                                ? <div className="qc-empty">No compatible quests right now.</div>
                                : (
                                    <div className="qc-list">
                                        {rows.map(row => (
                                            <QuestCard
                                                key={row.quest.id}
                                                row={row}
                                                questify={questify}
                                                showArtwork={settings.store.showArtwork !== false}
                                            />
                                        ))}
                                    </div>
                                )
                    }

                    <div className="qc-foot">
                        {entries.length > 0 ? `${entries.length} active` : "Idle"}
                        <span className="qc-foot-warn"> · automates Discord quests</span>
                    </div>
                </div>
            )}
        </div>
    );
}

const styles = `
.qc-root {
    position: fixed;
    z-index: 10000;
    font-family: var(--font-primary, "gg sans", sans-serif);
    color: var(--text-normal, #dbdee1);
}
.qc-root.qc-top-right { top: 56px; right: 16px; }
.qc-root.qc-top-left { top: 56px; left: 16px; }
.qc-root.qc-bottom-right { bottom: 24px; right: 16px; }
.qc-root.qc-bottom-left { bottom: 24px; left: 16px; }

.qc-fab {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 36px;
    padding: 0 12px;
    border-radius: 18px;
    border: 1px solid var(--border-subtle, rgba(255, 255, 255, .08));
    background: var(--background-floating, #18191c);
    color: var(--text-normal, #dbdee1);
    box-shadow: 0 4px 14px rgba(0, 0, 0, .4);
    cursor: pointer;
    font: inherit;
    font-size: 13px;
    font-weight: 600;
}
.qc-fab:hover { background: var(--background-modifier-hover, rgba(255, 255, 255, .06)); }
.qc-fab.qc-active { border-color: var(--brand-500, #5865f2); }

.qc-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 9px;
    background: var(--brand-500, #5865f2);
    color: #fff;
    font-size: 11px;
}

.qc-panel {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    display: flex;
    flex-direction: column;
    width: 380px;
    max-height: min(72vh, 640px);
    padding: 12px;
    border: 1px solid var(--border-subtle, rgba(255, 255, 255, .08));
    border-radius: 14px;
    background:
        radial-gradient(130% 90% at 100% 0%, rgba(88, 101, 242, .16), transparent 62%),
        var(--background-floating, #18191c);
    box-shadow: 0 10px 32px rgba(0, 0, 0, .5);
}
.qc-root.qc-top-left .qc-panel,
.qc-root.qc-bottom-left .qc-panel { left: 0; right: auto; }
.qc-root.qc-bottom-right .qc-panel,
.qc-root.qc-bottom-left .qc-panel { top: auto; bottom: calc(100% + 8px); }

.qc-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 10px;
}
.qc-head-left {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--header-primary, #f2f3f5);
}
.qc-title {
    font-size: 15px;
    font-weight: 800;
    letter-spacing: .04em;
    text-transform: uppercase;
}
.qc-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 20px;
    height: 20px;
    padding: 0 6px;
    border-radius: 10px;
    background: var(--brand-500, #5865f2);
    color: #fff;
    font-size: 11px;
    font-weight: 700;
}
.qc-head-actions { display: flex; gap: 6px; }

.qc-chip {
    padding: 4px 9px;
    border: 1px solid var(--border-subtle, rgba(255, 255, 255, .08));
    border-radius: 999px;
    background: transparent;
    color: var(--text-normal, #dbdee1);
    cursor: pointer;
    font: inherit;
    font-size: 11px;
    font-weight: 600;
}
.qc-chip:hover:not(:disabled) { background: var(--background-modifier-hover, rgba(255, 255, 255, .06)); }
.qc-chip:disabled { cursor: default; opacity: .4; }
.qc-chip-primary {
    border-color: transparent;
    background: var(--brand-500, #5865f2);
    color: #fff;
}
.qc-chip-primary:hover:not(:disabled) { background: var(--brand-560, #4752c4); }

.qc-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 0;
    overflow-y: auto;
    padding-right: 2px;
}
.qc-list::-webkit-scrollbar { width: 6px; }
.qc-list::-webkit-scrollbar-thumb {
    border-radius: 3px;
    background: var(--scrollbar-thin-thumb, rgba(255, 255, 255, .16));
}

.qc-card {
    flex: none;
    overflow: hidden;
    border: 1px solid var(--border-subtle, rgba(255, 255, 255, .06));
    border-radius: 12px;
    background: var(--background-secondary, #2b2d31);
}
.qc-card-running { border-color: var(--qc-accent, var(--brand-500, #5865f2)); }

.qc-hero {
    position: relative;
    flex: none;
    height: 132px;
    background: linear-gradient(135deg, var(--qc-accent-soft, rgba(88, 101, 242, .18)), transparent);
}
.qc-hero-img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
}
.qc-hero-shade {
    position: absolute;
    inset: 0;
    background:
        linear-gradient(180deg, transparent 42%, var(--background-secondary, #2b2d31) 100%),
        linear-gradient(180deg, rgba(0, 0, 0, .05) 0%, rgba(0, 0, 0, .35) 55%, rgba(0, 0, 0, .55) 100%);
}
.qc-hero-time {
    position: absolute;
    top: 8px;
    right: 8px;
    padding: 3px 8px;
    border-radius: 999px;
    background: rgba(0, 0, 0, .55);
    color: #fff;
    font-size: 10px;
    font-weight: 600;
    letter-spacing: .02em;
    backdrop-filter: blur(4px);
}
.qc-hero-text {
    position: absolute;
    right: 10px;
    bottom: 8px;
    left: 10px;
    min-width: 0;
}
.qc-hero-title {
    overflow: hidden;
    color: #fff;
    font-size: 15px;
    font-weight: 800;
    line-height: 1.25;
    text-overflow: ellipsis;
    text-shadow: 0 1px 6px rgba(0, 0, 0, .65);
    white-space: nowrap;
}
.qc-hero-sub {
    overflow: hidden;
    margin-top: 1px;
    color: rgba(255, 255, 255, .82);
    font-size: 11px;
    font-weight: 500;
    text-overflow: ellipsis;
    text-shadow: 0 1px 5px rgba(0, 0, 0, .6);
    white-space: nowrap;
}

.qc-card-body { padding: 10px; }

.qc-reward {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    margin-bottom: 9px;
}
.qc-reward-icon {
    flex: none;
    width: 22px;
    height: 22px;
    border-radius: 6px;
    object-fit: cover;
    background: var(--background-modifier-accent, rgba(255, 255, 255, .1));
}
.qc-reward-name {
    overflow: hidden;
    color: var(--text-normal, #dbdee1);
    font-size: 12px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.qc-reward-time {
    margin-left: auto;
    flex: none;
    color: var(--text-muted, #949ba4);
    font-size: 10px;
    font-weight: 600;
}

.qc-progress-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 5px;
    color: var(--text-muted, #949ba4);
    font-size: 11px;
    font-weight: 600;
}
.qc-progress-percent { color: var(--text-normal, #dbdee1); }

.qc-bar {
    overflow: hidden;
    height: 6px;
    border-radius: 3px;
    background: var(--background-modifier-accent, rgba(255, 255, 255, .1));
}
.qc-bar-fill {
    height: 100%;
    border-radius: 3px;
    background: var(--qc-accent, var(--brand-500, #5865f2));
    transition: width .4s ease;
}

.qc-status {
    display: flex;
    align-items: center;
    gap: 5px;
    overflow: hidden;
    margin-top: 6px;
    color: var(--text-muted, #949ba4);
    font-size: 11px;
    text-overflow: ellipsis;
    white-space: nowrap;
}
.qc-dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--qc-accent, var(--brand-500, #5865f2));
    animation: qc-pulse 1.6s ease-in-out infinite;
}
.qc-error {
    overflow: hidden;
    display: -webkit-box;
    margin-top: 6px;
    padding: 5px 7px;
    border-radius: 6px;
    background: rgba(237, 66, 69, .12);
    color: var(--status-danger, #ed4245);
    font-size: 11px;
    line-height: 1.35;
    word-break: break-word;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
}
@keyframes qc-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: .35; }
}

.qc-action {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    width: 100%;
    height: 34px;
    margin-top: 9px;
    border: none;
    border-radius: 8px;
    cursor: pointer;
    font: inherit;
    font-size: 12px;
    font-weight: 800;
    letter-spacing: .03em;
    text-transform: uppercase;
    transition: filter .12s ease, background .12s ease;
}
.qc-action:hover { filter: brightness(1.12); }
.qc-action-icon { font-size: 10px; }
.qc-start {
    background: var(--qc-accent, var(--brand-500, #5865f2));
    color: #fff;
}
.qc-pause {
    border: 1px solid var(--qc-accent, var(--brand-500, #5865f2));
    background: var(--qc-accent-soft, rgba(88, 101, 242, .18));
    color: var(--header-primary, #f2f3f5);
}

.qc-empty, .qc-note {
    padding: 10px;
    border-radius: 8px;
    background: var(--background-secondary, #2b2d31);
    color: var(--text-muted, #949ba4);
    font-size: 12px;
    line-height: 1.45;
}
.qc-note-title { margin-bottom: 6px; color: var(--text-normal, #dbdee1); font-weight: 700; }
.qc-note ol { margin: 0 0 6px; padding-left: 18px; }
.qc-note-warn { color: var(--status-warning, #f0b232); font-size: 11px; }

.qc-foot {
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid var(--border-subtle, rgba(255, 255, 255, .06));
    color: var(--text-muted, #949ba4);
    font-size: 11px;
}
.qc-foot-warn { opacity: .75; }
`;

let container: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

export default definePlugin({
    name: "Quest Control",
    description: "Floating panel on the Quests page to start, pause and resume Questify auto-completion.",
    tags: ["Utility"],
    authors: [{ name: "chocmancito", id: 175068613n }],
    settings,
    startAt: StartAt.WebpackReady,

    start() {
        if (container) return;

        installLogCapture();

        const style = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = styles;
        document.head.appendChild(style);

        container = document.createElement("div");
        container.id = CONTAINER_ID;
        document.body.appendChild(container);

        root = createRoot(container);
        root.render(<QuestControl />);
    },

    stop() {
        uninstallLogCapture?.();

        root?.unmount();
        root = null;

        container?.remove();
        container = null;

        document.getElementById(STYLE_ID)?.remove();
    },
});
