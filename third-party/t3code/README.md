# Adapted T3 Code presentation and account code

Upstream: [pingdotgg/t3code](https://github.com/pingdotgg/t3code), pinned commit [`8760d063e903406c8e8f695b0852c0a15fc1e00f`](https://github.com/pingdotgg/t3code/commit/8760d063e903406c8e8f695b0852c0a15fc1e00f), retrieved 2026-11-01. Copyright (c) 2026 T3 Tools Inc. The complete MIT notice is retained in [LICENSE](LICENSE).

Copied/adapted portions:

| Upstream source | Harness adaptation | Original SHA-256 |
|---|---|---|
| [`ProviderCredentialStore.ts`](https://github.com/pingdotgg/t3code/blob/8760d063e903406c8e8f695b0852c0a15fc1e00f/apps/server/src/provider/ProviderCredentialStore.ts), tuple hash and `provider-auth-` namespace | `packages/runtime/account-profile.ts`; Node crypto replaces Effect crypto | `c8e1cc5ba916703f33ba6079fabe313cc1e54dbd4c0699dcffef20ee49ed8105` |
| [`ChatGptAccountPicker.tsx`](https://github.com/pingdotgg/t3code/blob/8760d063e903406c8e8f695b0852c0a15fc1e00f/apps/web/src/components/settings/ChatGptAccountPicker.tsx), account selection/fallback and radio composition | `apps/web/src/Connections.tsx`; existing harness controls and durable commands replace T3 UI/RPC | `7be76c21b514331c643864d4c32d07d84fa320265c9db2c1ba299f5ebd4f8a58` |
| [`settingsLayout.tsx`](https://github.com/pingdotgg/t3code/blob/8760d063e903406c8e8f695b0852c0a15fc1e00f/apps/web/src/components/settings/settingsLayout.tsx), lines 209–265, 445–502, 548–587 | `Settings.tsx` and `settings.css`: section headings, responsive label/control rows and independently scrolling content. Harness commands replace scoped T3 RPC. | `2129709e4e6bc6017bc24282326bc23ae5834c6ee204ee254860f927fa7045b0` |
| [`SettingsSidebarNav.tsx`](https://github.com/pingdotgg/t3code/blob/8760d063e903406c8e8f695b0852c0a15fc1e00f/apps/web/src/components/settings/SettingsSidebarNav.tsx), lines 113–146, 211–338 | `Settings.tsx`: local search, current-section state and focus visibility. Twelve supported sections replace the upstream inventory; no T3 authentication, services or router copied. | `b89043690e92fb7d5c3545a0bb7a3c1896aa84762ef41291e940f54181e7cc9f` |
| [`_chat.settings.tsx`](https://github.com/pingdotgg/t3code/blob/8760d063e903406c8e8f695b0852c0a15fc1e00f/apps/web/src/routes/_chat.settings.tsx), lines 109–149 | Parent-modal child layout, sidebar/content split and fixed header contract; Harness shared Modal owns focus and modality. | `bd646519cd3ad8ef6546a44046befca8cb8db86eba2b0b5633b4b96132440d3f` |

Taken later, from commit [`252fe84de19fd2ac9ea8e60ea1173689d1ff80bc`](https://github.com/pingdotgg/t3code/commit/252fe84de19fd2ac9ea8e60ea1173689d1ff80bc), retrieved 2026-12-27 under the same licence:

| Upstream source | Harness adaptation | Original SHA-256 |
|---|---|---|
| [`ModelPickerSidebar.tsx`](https://github.com/pingdotgg/t3code/blob/252fe84de19fd2ac9ea8e60ea1173689d1ff80bc/apps/web/src/components/chat/ModelPickerSidebar.tsx) | `apps/web/src/ModelPicker.tsx`, `model-picker.css`: provider rail | `59bed43fb67d4717a619d1664ed8085ee03ba2bf2465a3369281b4203afbcd18` |
| [`ModelListRow.tsx`](https://github.com/pingdotgg/t3code/blob/252fe84de19fd2ac9ea8e60ea1173689d1ff80bc/apps/web/src/components/chat/ModelListRow.tsx) | `apps/web/src/ModelPicker.tsx`, `model-picker.css`: model rows with shortcut keys | `70eae8f0631f0e04522f53923257ae084026e43e5c2ef6ef3138f00f28caeab5` |
| [`logoPaths.ts`](https://github.com/pingdotgg/t3code/blob/252fe84de19fd2ac9ea8e60ea1173689d1ff80bc/apps/web/src/components/logoPaths.ts), OpenAI and Claude marks | `apps/web/src/provider-icons.tsx` | `a821a8a583ca5f5d0483c428d8009a14712dd414cd555a129b4ac4b0180f295c` |
| [`provider-copilot`](https://github.com/pingdotgg/t3code/blob/252fe84de19fd2ac9ea8e60ea1173689d1ff80bc/packages/provider-copilot/src/client.ts), [`provider-cursor`](https://github.com/pingdotgg/t3code/blob/252fe84de19fd2ac9ea8e60ea1173689d1ff80bc/packages/provider-cursor/src/client.ts), [`provider-opencode`](https://github.com/pingdotgg/t3code/blob/252fe84de19fd2ac9ea8e60ea1173689d1ff80bc/packages/provider-opencode/src/client.ts) and [`providerClients.ts`](https://github.com/pingdotgg/t3code/blob/252fe84de19fd2ac9ea8e60ea1173689d1ff80bc/packages/client-runtime/src/providerClients.ts) (xAI) marks | `apps/web/src/provider-icons.tsx` | `108ad813a301ae186676e931e4d9b72f0387adab45e64a135cfef970f3a596b1`, `952a0af028c3a6db52dd02111e73fc5112d2791ef2a4626fdeb91f777597b631`, `735b13041f269087a0ea557bb437896349457b3fecddf3c06cd952c9c1be80de`, `1cd08451b33ec6f65d753d1f4cf2d2fbb811afa58b4ab1a71375faa30f32dcff` |

The marks belong to their owners and only name the provider. The Gemini mark comes from Simple Icons (CC0).

The integration adopts T3's separate provider-instance identity model. Harness Store metadata and its existing Pi/official runtime adapters supply account persistence, isolated native profiles, run/session pinning and cancellation. No Effect runtime, arbitrary environment settings, managed ChatGPT token broker, automatic account rotation or billing fallback was copied or enabled. Native subscription sign-in remains explicit.

License SHA-256: `935d8f2af0c703f9c39517ee57cc4930b19d02d533be930b63f0e82f93614b43`. Desktop packaging retains this directory under `resources/host/third-party/t3code`.

The settings source files and license were rechecked at this exact pin on 2026-11-06 UTC. These are selective presentation adaptations, not a complete source port or latest-upstream parity claim. About & Licenses exposes the T3 attribution; the full unchanged MIT notice remains in LICENSE.
