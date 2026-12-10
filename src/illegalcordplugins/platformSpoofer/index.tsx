/*
 * Vencord, a Discord client mod
 * Copyright (c) 2023 Vendicated and contributors
 * SPDX-License-Identifier: GPL-3.0-or-later
 */

import { definePluginSettings } from "@api/Settings";
import { Notice } from "@components/Notice";
import { EquicordDevs } from "@utils/constants";
import definePlugin, { OptionType } from "@utils/types";
import { UserStore } from "@webpack/common";

const settings = definePluginSettings({
    platform: {
        type: OptionType.SELECT,
        description: "What platform to pretend you're on.",
        restartNeeded: true,
        options: [
            {
                label: "Desktop",
                value: "desktop",
                default: true,
            },
            {
                label: "Web",
                value: "web",
            },
            {
                label: "Android",
                value: "android"
            },
            {
                label: "iOS",
                value: "ios"
            },
            {
                label: "Xbox",
                value: "xbox",
            },
            {
                label: "Playstation",
                value: "playstation",
            },
            {
                label: "VR",
                value: "vr",
            },
        ]
    }
});

export default definePlugin({
    name: "PlatformSpoofer",
    description: "Spoof what platform or device you're on",
    tags: ["Utility"],
    authors: [EquicordDevs.Drag, EquicordDevs.neoarz],
    settingsAboutComponent: () => (
        <Notice.Warning>
            We can't guarantee this plugin won't get you warned or banned. Choosing Xbox/Playstation/VR may make your client an outdated version.
        </Notice.Warning>
    ),
    settings: settings,
    patches: [
        {
            find: "_doIdentify(){",
            replacement: [
                {
                    // Legacy anchor. Kept optional (noWarn) so an update that removes it
                    // doesn't spam the console with "had no effect".
                    match: /window._ws=null,null!=\i/,
                    replace: "false",
                    noWarn: true
                },
                {
                    // Current Discord destructures the identify info as
                    //   let { token, properties = {}, presence } = info;
                    // and then reuses `properties` in the IDENTIFY payload.
                    // Merge our spoofed os/browser/device into that object.
                    match: /let\{token:(\i),properties:(\i)=\{\},presence:(\i)\}=(\i)/,
                    replace: "let{token:$1,properties:$2={},presence:$3}=$4;Object.assign($2,$self.getPlatform(true))"
                },
            ]
        }
    ],
    getPlatform(bypass, userId?: any) {
        const platform = settings.store.platform ?? "desktop";

        if (bypass || userId === UserStore.getCurrentUser()?.id) {
            switch (platform) {
                case "desktop":
                    return { os: "Windows", browser: "Discord Client", device: "" };
                case "web":
                    return { os: "Windows", browser: "Discord Web", device: "" };
                case "ios":
                    return { os: "iOS", browser: "Discord iOS", device: "Discord iOS" };
                case "android":
                    return { os: "Android", browser: "Discord Android", device: "Discord Android" };
                case "xbox":
                    return { os: "Xbox", browser: "Discord Embedded", device: "Xbox" };
                case "playstation":
                    return { os: "Playstation", browser: "Discord Embedded", device: "PlayStation" };
                case "vr":
                    return { os: "Android", browser: "Discord VR", device: "Meta Quest" };
                default:
                    return null;
            }
        }

        return null;
    }
});
