import {e2ePlaywrightConfig} from './playwright-config-factory';
export default e2ePlaywrightConfig({
  /* The first host page includes cold Vite source transforms before React mounts. */
  testMatch:['appearance-theme.spec.ts','settings-leaf-selects.spec.ts','settings-controls.spec.ts','settings-loading.spec.ts','settings-power.spec.ts','network-proxy-settings.spec.ts','settings-search-targeting.spec.ts'],expectTimeout:15000,
  output:{dir:'.harness-settings-leaf-selects',dirEnv:'GEN_SETTINGS_LEAF_SELECTS_OUTPUT'},
  use:{baseURL:'http://127.0.0.1:5794',channel:'chrome',headless:true,serviceWorkers:'block',viewport:{width:1440,height:1000},trace:'retain-on-failure',screenshot:'only-on-failure'},
  webServer:{viteConfig:'settings-leaf-selects',port:5794},
});
