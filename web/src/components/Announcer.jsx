import { useEffect, useState } from 'react';
import { clean } from '../lib/format.js';

// Screen readers hear the moments that matter (wickets, boundaries, end of
// over), not a stream of every dot ball.
export default function Announcer({ event }) {
  const [text, setText] = useState('');
  useEffect(() => {
    if (!event) return;
    const s = event.score;
    const score = `${s.runs} for ${s.wickets} after ${s.overs} overs`;
    let t = '';
    if (event.wicket) t = `Wicket! ${clean(event.wicket.playerOut)} is out. ${score}.`;
    else if (event.runsBat === 6) t = `Six by ${clean(event.batter)}. ${score}.`;
    else if (event.runsBat === 4) t = `Four by ${clean(event.batter)}. ${score}.`;
    else if (event.endsOver) t = `End of over. ${score}.`;
    if (event.endsMatch && event.result) t += ` ${event.result}.`;
    if (t) setText(t);
  }, [event]);
  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true">
      {text}
    </div>
  );
}
