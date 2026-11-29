import Layout from "@theme/Layout";
import { useRef, useState, type CSSProperties } from "react";
import { useQueue, useSpeech } from "react-text-to-speech";

function SpeechPanel({ title, defaultText, preserveUtteranceQueue }: { title: string; defaultText: string; preserveUtteranceQueue?: boolean }) {
  const [text, setText] = useState(defaultText);
  const [rate, setRate] = useState(1);
  const [queueChangeCount, setQueueChangeCount] = useState(0);
  // Keep the latest count in a ref so the callback identity stays stable.
  const queueChangeCountRef = useRef(0);

  const { speechStatus, start, stop } = useSpeech({
    text,
    stableText: true,
    rate,
    preserveUtteranceQueue,
    onQueueChange: () => {
      queueChangeCountRef.current += 1;
      setQueueChangeCount(queueChangeCountRef.current);
    },
  });

  return (
    <section style={{ border: "1px solid var(--ifm-color-emphasis-300)", borderRadius: 8, padding: "1rem", minWidth: 320, flex: 1 }}>
      <h4>{title}</h4>
      <textarea rows={4} style={{ width: "100%" }} value={text} onChange={(event) => setText(event.target.value)} />
      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", margin: "0.75rem 0" }}>
        <label htmlFor={`rate-${title}`}>Rate:</label>
        <input id={`rate-${title}`} type="range" value={rate} step={0.1} min={0.1} max={10} onChange={(event) => setRate(+event.target.value)} />
        <span>{rate.toFixed(1)}</span>
      </div>
      <div style={{ display: "flex", gap: "0.5rem" }}>
        <button disabled={speechStatus === "started" || speechStatus === "queued"} onClick={start}>
          Start
        </button>
        <button disabled={speechStatus === "stopped"} onClick={stop}>
          Stop
        </button>
        <button
          disabled={speechStatus === "stopped"}
          onClick={() => {
            // Two synchronous stops must behave like one: a single queue change
            // emission and no residual entry.
            stop();
            stop();
          }}
        >
          Double stop
        </button>
      </div>
      <p style={{ marginTop: "0.75rem" }}>
        Status: <strong>{speechStatus}</strong>
        <br />
        onQueueChange emissions: <strong>{queueChangeCount}</strong>
      </p>
    </section>
  );
}

export default function MultiInstanceDemo() {
  const { queue } = useQueue();

  return (
    <Layout title="Multi-instance demo">
      <main style={{ padding: "2rem 1rem", maxWidth: 960, margin: "0 auto" }}>
        <h2>Multi-instance speech queue demo</h2>
        <p>
          Start both instances, then drag a rate slider while the first one is speaking. The current sentence keeps running without restarting, while the next utterance uses the
          new rate. Stopping one instance never clears the other instance's entry.
        </p>
        <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap" }}>
          <SpeechPanel title="Instance A" defaultText="This is the first paragraph. It keeps speaking even when its rate slider moves." />
          <SpeechPanel
            title="Instance B"
            defaultText="This is the second paragraph. It waits in the shared queue and speaks with whatever rate is active when its turn comes."
            preserveUtteranceQueue
          />
        </div>
        <section style={{ marginTop: "2rem" }}>
          <h4>
            useQueue snapshot ({queue.length} {queue.length === 1 ? "entry" : "entries"})
          </h4>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={cellStyle}>text</th>
                <th style={cellStyle}>rate</th>
                <th style={cellStyle}>pitch</th>
                <th style={cellStyle}>volume</th>
                <th style={cellStyle}>lang</th>
                <th style={cellStyle}>voice</th>
              </tr>
            </thead>
            <tbody>
              {queue.map((entry, index) => (
                <tr key={index}>
                  <td style={cellStyle}>{entry.text}</td>
                  <td style={cellStyle}>{entry.rate}</td>
                  <td style={cellStyle}>{entry.pitch}</td>
                  <td style={cellStyle}>{entry.volume}</td>
                  <td style={cellStyle}>{entry.lang || "—"}</td>
                  <td style={cellStyle}>{entry.voice?.voiceURI || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {queue.length === 0 && <p>The queue is empty.</p>}
        </section>
      </main>
    </Layout>
  );
}

const cellStyle: CSSProperties = {
  border: "1px solid var(--ifm-color-emphasis-300)",
  padding: "0.5rem",
  textAlign: "left",
};
