import {File,Lock} from 'lucide-react';
import type {MessageAttachment} from '../../../packages/contracts';
import './composer-entry.css';

export function MessageAttachments({attachments}:{attachments?:readonly MessageAttachment[]}) {
  if (!attachments?.length) return null;
  const countLabel = `${attachments.length} ${attachments.length === 1 ? 'attachment' : 'attachments'}`;
  return (
    <ul className="message-attachments" aria-label={countLabel}>
      {attachments.map(attachment => {
        const readOnly = !attachment.writable;
        const accessibleName = readOnly ? `${attachment.label}, read only` : attachment.label;
        return (
          <li key={attachment.id} className="message-attachment-item">
            <a
              className="message-attachment-chip"
              href={`/api/resources/${encodeURIComponent(attachment.id)}/content`}
              target="_blank"
              rel="noreferrer"
              aria-label={accessibleName}
              title={readOnly ? `${attachment.label} (read only)` : attachment.label}
            >
              <File size={12} aria-hidden="true" className="message-attachment-icon" />
              <span className="message-attachment-label">{attachment.label}</span>
              {readOnly && <Lock size={10} aria-hidden="true" className="message-attachment-readonly" />}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
