import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import {ChatBackdrop,chatBackdropMotionEnabled,chatBackdropParallaxTarget} from '../packages/ui-shell/ChatBackdrop.tsx';

describe('chatBackdropMotionEnabled',()=>{
  it('is enabled only when reduced motion, document motion and panel policy all allow motion',()=>{
    expect(chatBackdropMotionEnabled(false,undefined,undefined)).toBe(true);
    expect(chatBackdropMotionEnabled(false,'system','true')).toBe(true);
  });

  it.each([
    [true,undefined,undefined],
    [false,'reduced',undefined],
    [false,'off',undefined],
    [false,undefined,'false'],
  ])('is disabled for reduced/off inputs %j',(reducedMotion,documentMotion,panelAnimations)=>{
    expect(chatBackdropMotionEnabled(reducedMotion,documentMotion,panelAnimations)).toBe(false);
  });
});

describe('chatBackdropParallaxTarget',()=>{
  const rect={left:100,top:50,width:200,height:100};

  it('maps the owner center to zero and edges to the bounded shift',()=>{
    expect(chatBackdropParallaxTarget(200,100,rect)).toEqual({x:0,y:0});
    expect(chatBackdropParallaxTarget(100,50,rect)).toEqual({x:-12,y:-12});
    expect(chatBackdropParallaxTarget(300,150,rect)).toEqual({x:12,y:12});
  });

  it('clamps pointers outside the owner instead of exceeding the visual bounds',()=>{
    expect(chatBackdropParallaxTarget(-1000,-1000,rect)).toEqual({x:-12,y:-12});
    expect(chatBackdropParallaxTarget(1000,1000,rect)).toEqual({x:12,y:12});
  });

  it('rejects a zero-size owner rectangle',()=>{
    expect(chatBackdropParallaxTarget(0,0,{...rect,width:0})).toBeNull();
    expect(chatBackdropParallaxTarget(0,0,{...rect,height:0})).toBeNull();
  });
});

describe('ChatBackdrop static markup',()=>{
  it('renders the decorative hidden backdrop layers',()=>{
    const html=renderToStaticMarkup(createElement(ChatBackdrop));
    expect(html).toContain('class="chat-halftone-bg"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('class="chat-halftone-aurora"');
    expect(html).toContain('class="chat-halftone-accent"');
    expect(html).toContain('class="chat-halftone-vignette"');
  });
});
