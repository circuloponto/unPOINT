import type { ReactNode } from 'react';
import { Library } from '../shell/Library';

/** Common three-column layout: library | workspace | inspector. */
export function ScreenFrame({
  title,
  subtitle,
  main,
  right,
  libraryFooter,
  noLibrary,
}: {
  title: string;
  subtitle?: string;
  main: ReactNode;
  right?: ReactNode;
  libraryFooter?: ReactNode;
  noLibrary?: boolean;
}) {
  const cls = ['body', !right && 'no-right', noLibrary && 'no-left'].filter(Boolean).join(' ');
  return (
    <div className={cls}>
      {!noLibrary && <Library footer={libraryFooter} />}
      <main className="main">
        <div className="screen-title">
          <h1>{title}</h1>
          {subtitle && <span className="label">{subtitle}</span>}
        </div>
        {main}
      </main>
      {right && <aside className="right">{right}</aside>}
    </div>
  );
}
