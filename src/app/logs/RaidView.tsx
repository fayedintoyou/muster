import { Cue, Heading } from './shared';
import type { Other } from './types';
import { useAnswer } from './useAnswer';

// The raid's view of one fight (docs/logs-deeper.md). Slice 2 owns this file.
export function RaidView({ api, report, fight }: { base: string; api: string; report: string; fight: string }) {
  const { answer } = useAnswer<{ status: 'ready' }>(`${api}/${report}/${fight}`);
  return (
    <>
      <Heading text={undefined} />
      <div className="logs-slot">
        <Cue answer={answer as Other | null} />
      </div>
    </>
  );
}
