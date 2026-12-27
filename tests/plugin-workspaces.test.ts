import {describe,expect,it} from 'vitest';
import {pluginManifestSchema,pluginWorkspaceContributionSchema} from '../packages/plugins/contracts.ts';

const manifest={id:'sample-plugin',name:'Sample',version:'1.0.0',apiVersion:1,compatibleGenVersions:'>=0.6.4 <0.7.0',frontendEntry:'frontend/index.html',hostEntry:'host/index.mjs'};
const workspace={id:'overview',title:'Overview',icon:'network',entryView:'overview-map',defaultLayout:'overview'};
describe('installed plug-in workspace contributions',()=>{
  it('preserves old manifests and validates additive bounded metadata',()=>{
    expect(pluginManifestSchema.parse(manifest).workspaces).toBeUndefined();
    expect(pluginManifestSchema.parse({...manifest,workspaces:[workspace]}).workspaces).toEqual([workspace]);
    expect(()=>pluginManifestSchema.parse({...manifest,workspaces:[workspace,workspace]})).toThrow();
    expect(()=>pluginWorkspaceContributionSchema.parse({...workspace,entryView:'https://example.com'})).toThrow();
    expect(()=>pluginWorkspaceContributionSchema.parse({...workspace,authority:{kind:'local'}})).toThrow();
  });
});
