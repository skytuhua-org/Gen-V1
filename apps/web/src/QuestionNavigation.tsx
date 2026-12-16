import { Children, createContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useStateStore, type ComponentRenderProps } from '@json-render/react';
import type { SurfaceSpec } from '../../../packages/contracts';
import { statePath } from './task-context';
import { useSecureArtifact } from './secure-artifact-context';
import './question-navigation.css';

export const QuestionNavigationFocus = createContext<{
  keys: ReadonlySet<string>;
  trail: ReadonlySet<string>;
  activeKey?: string;
  focusSelectedQuestion: () => void;
} | null>(null);

type Question = {
  id: string;
  title: string;
  rootId: string;
  parentTitle?: string;
  ancestors: { key: string; defaultOpen: boolean }[];
  children: Question[];
};

function questionsIn(elements: SurfaceSpec['elements'], ids: string[], seen: Set<string>, parent?: Question): Question[] {
  return ids.flatMap(id => {
    const element = elements[id];
    if (seen.has(id) || element?.type !== 'Disclosure' || typeof element.props.title !== 'string' || typeof element.props.stateKey !== 'string') return [];
    seen.add(id);
    const question: Question = {
      id,
      title: element.props.title,
      rootId: parent?.rootId ?? id,
      parentTitle: parent?.title,
      ancestors: [...(parent?.ancestors ?? []), {key:element.props.stateKey, defaultOpen:element.props.defaultOpen === true}],
      children: [],
    };
    question.children = questionsIn(elements, element.children ?? [], seen, question);
    return [question];
  });
}

export function QuestionNavigation({element, elements, children}: {
  element: ComponentRenderProps['element'];
  elements: SurfaceSpec['elements'];
  children: ReactNode;
}) {
  const store = useStateStore();
  const artifact = useSecureArtifact();
  const ids = element.children ?? [];
  const roots = questionsIn(elements, ids, new Set());
  const descendants = (questions: Question[]): Question[] => questions.flatMap(question => [question, ...descendants(question.children)]);
  const questions = descendants(roots);
  const navigationKeys = new Set(questions.map(question => question.ancestors.at(-1)!.key));
  const titles = questions.map(question => question.title.trim().replace(/\s+/g, ' '));
  const compact = roots.length <= 3 && questions.length <= 4 && navigationKeys.size === questions.length &&
    questions.every(question => question.ancestors.length <= 2) && titles.every(Boolean) && new Set(titles).size === titles.length;
  const selection = statePath(element.props.stateKey);
  const saved = store.get(selection);
  const openQuestions = questions.filter(question => question.ancestors.every(({key, defaultOpen}) =>
    (store.get(statePath(key)) ?? defaultOpen) === true));
  const knownRoots = useRef(new Set(roots.map(root => root.id)));
  const activeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const arrived = roots.findLast(root => !knownRoots.current.has(root.id) && openQuestions.includes(root));
    knownRoots.current = new Set(roots.map(root => root.id));
    // A continuation may explicitly publish a new open root. Update only the
    // visible answer, leaving focus in the composer and prior branches intact.
    if (arrived && artifact?.editable !== false && artifact?.active !== false) store.set(selection, arrived.id);
  }, [artifact?.active, artifact?.editable, openQuestions, roots, selection, store]);
  const active = questions.find(question => question.id === saved && openQuestions.includes(question)) ?? openQuestions.at(-1);
  const answerDescription = compact && active
    ? [active.title, active.parentTitle && `Follow-up to ${active.parentTitle}`].filter(Boolean).join(' ')
    : undefined;
  const trail = new Set(active?.ancestors.map(({key}) => key));
  const activeKey = active?.ancestors.at(-1)?.key;
  const select = (question: Question) => {
    for (const {key} of question.ancestors) {
      if (store.get(statePath(key)) !== true) store.set(statePath(key), true);
    }
    store.set(selection, question.id);
  };
  const index = (items: Question[]) => <ul>{items.map(question =>
    <li key={question.id}><button ref={question.id === active?.id ? activeButton : undefined} type="button" aria-current={question.id === active?.id || undefined} onClick={() => select(question)}>{question.title}</button>
      {question.children.length > 0 && index(question.children)}
    </li>,
  )}</ul>;
  const rendered = Children.toArray(children);
  if (!roots.length || rendered.length !== ids.length) return <>{children}</>;

  return <div className="question-navigation">
    <div className="question-navigation-layout" data-answer-selected={Boolean(active)} data-compact-questions={compact || undefined}>
      <nav aria-label="Questions" className="question-navigation-index">{index(roots)}</nav>
      <section aria-label="Selected answer" aria-description={answerDescription} className="question-navigation-answer">
        {!compact && (active ? <header>
          {active.parentTitle && <p className="question-navigation-path">Follow-up to <span>{active.parentTitle}</span></p>}
          <h3>{active.title}</h3>
        </header> : <p className="muted">Select a question to read its answer.</p>)}
        <QuestionNavigationFocus value={{keys:navigationKeys,trail,activeKey,focusSelectedQuestion: () => activeButton.current?.focus({ preventScroll: true })}}>
          {roots.map(root => <div key={root.id} className="question-navigation-panel" hidden={root.id !== active?.rootId}>
            {rendered[ids.indexOf(root.id)]}
          </div>)}
        </QuestionNavigationFocus>
      </section>
    </div>
    {rendered.filter((_, index) => !roots.some(root => root.id === ids[index]))}
  </div>;
}
