import {Skeleton} from './LoadingState';
import './settings.css';

// Use the destination's layout classes so its breakpoints and reserved areas agree.
export function ConversationSkeleton() {
  return <div className="loading-conversation" aria-hidden="true">
    <div className="loading-message loading-message-user"><span className="loading-skeleton loading-skeleton-line"/></div>
    <div className="loading-message"><Skeleton/></div>
  </div>;
}

export function ComposerSkeleton() {
  return <div className="loading-composer" aria-hidden="true">
    <span className="loading-skeleton loading-skeleton-line"/>
    <div className="loading-composer-controls"><span className="loading-skeleton loading-skeleton-control"/><span className="loading-skeleton loading-skeleton-icon"/></div>
  </div>;
}

export function SettingsSkeleton() {
  return <div className="settings-layout" aria-hidden="true">
    <div className="settings-navigation"><span className="loading-skeleton loading-skeleton-field"/>{[0, 1, 2, 3].map(group => <Skeleton key={group}/>)}</div>
    <div className="settings-content"><div className="settings-page-heading"><span className="loading-skeleton loading-skeleton-control"/></div><div className="settings-page-inner"><div className="settings-box">{[0, 1, 2].map(section => <div className="settings-row" key={section}><div className="settings-row-copy"><span className="loading-skeleton loading-skeleton-line"/><span className="loading-skeleton loading-skeleton-line"/></div><span className="loading-skeleton loading-skeleton-control"/></div>)}</div></div></div>
  </div>;
}
