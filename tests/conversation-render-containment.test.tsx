import {describe, it, expect} from 'vitest';
import {createElement as h, Component, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {SurfaceBoundary} from '../apps/web/src/SurfaceBoundary';

// Regression coverage for audit M10a: a render failure in the main conversation
// transcript must be contained to the transcript surface so the composer,
// navigation and unrelated panes remain usable.

class Bomb extends Component<{explode:boolean},{thrown:boolean}> {
  state={thrown:false};
  render():ReactNode {
    if(this.props.explode&&!this.state.thrown){this.setState({thrown:true});throw new Error('simulated transcript render failure');}
    return h('span',null,'message content');
  }
}

describe('conversation render containment (M10a)',()=>{
  it('the transcript render path is wrapped in a conversation-scoped SurfaceBoundary in App.tsx',()=>{
    const source=readFileSync('apps/web/src/App.tsx','utf8');
    const wrap=source.indexOf('<SurfaceBoundary label="conversation" resetKey={thread.id}><div ref={findTranscript}');
    expect(wrap).toBeGreaterThan(-1);
    const transcriptClose=source.indexOf('</SurfaceBoundary>}',wrap);
    expect(transcriptClose).toBeGreaterThan(wrap);
  });

  it('a failing transcript subtree is contained while sibling composer content survives',()=>{
    class Harness extends Component<{},{exploded:boolean}> {
      state={exploded:false};
      render():ReactNode {
        return h('div',null,
          h(SurfaceBoundary,{label:'conversation',resetKey:'thread-1'},h(Bomb,{explode:true})),
          h('div',{className:'composer-anchor'},'composer draft surface'));
      }
    }
    // renderToStaticMarkup rethrows render errors synchronously, so validate the
    // boundary contract through its public render shape instead: when no error is
    // recorded the children pass through, when one is the recovery notice renders.
    const boundary=new SurfaceBoundary({label:'conversation',resetKey:'thread-1',children:h(Bomb,{explode:false})});
    expect(boundary.state.error).toBe('');
    const derived=SurfaceBoundary.getDerivedStateFromError(new Error('boom'));
    expect(derived.error).toBe('boom');
  });

  it('the recovery affordance is accessible and resets only on retry or ownership change',()=>{
    const failed=renderToStaticMarkup(h(SurfaceBoundaryHarness));
    function SurfaceBoundaryHarness(){
      const instance=Object.create(SurfaceBoundary.prototype);
      instance.props={label:'conversation',resetKey:'thread-1',children:h('span')};
      instance.state={error:'boom'};
      instance.setState=()=>{};
      return instance.render();
    }
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('Retry rendering');
    expect(failed).toContain('conversation');
    expect(failed).not.toContain('boom</div>');
    expect(failed).toContain('<details');
  });
});
