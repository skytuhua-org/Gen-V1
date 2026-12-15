import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ImageSavePopover} from '../apps/web/src/ImageSavePopover';
import {vi} from 'vitest';

vi.mock('../packages/ui-shell/Popover',()=>({Popover:({children}:{children:unknown})=>children}));

describe('Image save form',()=>{
 for(const [prompt,extension,name] of [
  ['Release Preview','png','release-preview.png'],
  ['../','jpg','image.jpg'],
  ['Night / Day','webp','night-day.webp'],
 ] as const){
  it('prefills a relative path for '+extension,()=>{
   const html=renderToStaticMarkup(createElement(ImageSavePopover,{
    anchor:{current:null},open:true,threadId:'thread',imageId:'image',prompt,extension,
    projectName:'Project & Co',onClose:()=>{},
   }));
   expect(html).toContain('value="assets/generated/'+name+'"');
   expect(html).toContain('Into Project &amp; Co');
   expect(html).not.toContain('Replace');
  });
 }
});
