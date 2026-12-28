// See a payroll sheet, payslips or register on screen before printing it.
// The preview is the very document that prints.
import React, { useMemo } from 'react';
import { FiPrinter, FiX } from 'react-icons/fi';
import Portal from '../../utils/Portal';
import printHtml from '../../utils/printHtml';
import safeHtml from '../../utils/safeHtml';

export default function PrintPreview({ title, html, onClose }) {
  const doc = useMemo(() => safeHtml(html), [html]);
  return (
    <Portal>
      <div className="k-hr-preview" role="dialog" aria-modal="true" aria-label={title}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
        <header>
          <h3>{title}</h3>
          <button type="button" className="btn" onClick={onClose} autoFocus><FiX /> Close</button>
          <button type="button" className="btn btn-primary" onClick={() => printHtml(html)}><FiPrinter /> Print</button>
        </header>
        <iframe title={title} srcDoc={doc} sandbox="allow-same-origin" />
      </div>
    </Portal>
  );
}
