import {afterEach,expect,it,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {DecodeText} from '../apps/web/src/DecodeText';

function setMotion(mode:string,reduced=false){
 vi.stubGlobal('window',{});
 vi.stubGlobal('document',{documentElement:{dataset:{motion:mode}}});
 vi.stubGlobal('matchMedia',()=>({matches:reduced}));
}

afterEach(()=>vi.unstubAllGlobals());

it('keeps the real input as the text content',()=>{
 setMotion('off');
 const text='The final decoded label';
 const html=renderToStaticMarkup(createElement(DecodeText,{text}));
 expect(html).toContain('<span class="decode-text-real">The final decoded label</span>');
});

it('marks the visual decode overlay as hidden from assistive technology',()=>{
 setMotion('system');
 const text='Visible accessible text';
 const html=renderToStaticMarkup(createElement(DecodeText,{text,animateOnMount:true}));
 expect(html).toContain('class="decode-text-overlay" aria-hidden="true"');
 expect(html).toContain('<span class="decode-text-real">Visible accessible text</span>');
});

it('shows plain text when reduced motion is active',()=>{
 setMotion('system',true);
 const html=renderToStaticMarkup(createElement(DecodeText,{text:'Reduced motion',animateOnMount:true}));
 expect(html).not.toContain('decode-text-overlay');
 expect(html).toContain('<span class="decode-text-real">Reduced motion</span>');
});

it('shows text longer than eighty characters immediately',()=>{
 setMotion('system');
 const text='x'.repeat(81);
 const html=renderToStaticMarkup(createElement(DecodeText,{text,animateOnMount:true}));
 expect(html).not.toContain('decode-text-overlay');
 expect(html).toContain(`<span class="decode-text-real">${text}</span>`);
});

it('restricts an artifact reveal to the requested title tail',()=>{
 setMotion('system');
 const html=renderToStaticMarkup(createElement(DecodeText,{
  text:'Compare supplied sources',animateOnMount:true,tailCharacters:4,maxDuration:150,animateOnChange:false,
 }));
 expect(html).toMatch(/data-text="Compare supplied sou[^"]{4}"/);
 expect(html).toContain('<span class="decode-text-real">Compare supplied sources</span>');
});
