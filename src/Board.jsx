import { useState, useEffect, useRef, useContext, useCallback } from "react";
import ToolBar from "./components/Toolbar";
import Steps from "./components/Steps";
import TrackList from "./components/TrackList";
import PlayHead from "./components/PlayHead";
import { Context } from "./Provider";
import useTimer from "./hooks/useTimer";
import useStyles from "./hooks/useStyles";
import Sound from "./utils/Sound";
import { soundFiles } from "./constants/config";
import "./Board.css";

function Board() {
  const baseBPMPerOneSecond = 60;
  const stepsPerBar = 8;
  const beatsPerBar = 4;
  const barsPerSequence = 2;
  const totalSteps = stepsPerBar * barsPerSequence;
  const totalBeats = beatsPerBar * barsPerSequence;

  const { sequence } = useContext(Context);
  const { trackList } = sequence;
  const sequenceID = sequence.id;

  const [BPM, setBPM] = useState(120);
  const [startTime, setStartTime] = useState(null);
  const [pastLapsedTime, setPastLapse] = useState(0);
  const [currentStepID, setCurrentStep] = useState(null);
  const [getNotesAreaWidthInPixels] = useStyles(totalSteps);

  const notesAreaWidthInPixels = getNotesAreaWidthInPixels(totalSteps);
  const timePerSequence = (baseBPMPerOneSecond / BPM) * 1000 * totalBeats;
  const timePerStep = timePerSequence / totalSteps;
  const isSequencePlaying = startTime !== null;
  const playerTime = useTimer(isSequencePlaying);
  const lapsedTime = isSequencePlaying
    ? Math.max(0, playerTime - startTime)
    : 0;
  const totalLapsedTime = pastLapsedTime + lapsedTime;

  // --- Sound lifecycle: one Sound per track, owned by the playback clock ---
  const soundsRef = useRef([]);
  const trackListRef = useRef(trackList);

  useEffect(() => {
    trackListRef.current = trackList;
  }, [trackList]);

  useEffect(() => {
    const sounds = trackListRef.current.map(
      (track) => new Sound(soundFiles[track.soundFile])
    );
    soundsRef.current = sounds;

    return () => {
      sounds.forEach((sound) => sound.dispose());
      if (soundsRef.current === sounds) {
        soundsRef.current = [];
      }
    };
  }, [sequenceID]);

  // --- Step tracking driven by the playback clock ---
  useEffect(() => {
    if (isSequencePlaying) {
      setCurrentStep(Math.floor(totalLapsedTime / timePerStep) % totalSteps);
    } else {
      setCurrentStep(null);
    }
  }, [isSequencePlaying, timePerStep, totalLapsedTime, totalSteps]);

  // --- Triggering: the clock decides which step sounds, not the view ---
  useEffect(() => {
    if (currentStepID === null) return;
    trackListRef.current.forEach((track, trackID) => {
      if (track.onNotes.indexOf(currentStepID) !== -1) {
        const sound = soundsRef.current[trackID];
        if (sound) sound.play();
      }
    });
  }, [currentStepID]);

  // Audition a track's sound when a note is clicked in the editor
  const playTrack = useCallback((trackID) => {
    const sound = soundsRef.current[trackID];
    if (sound) sound.play();
  }, []);

  // --- BPM: only accept valid positive numbers; rescale the clock so
  // changing tempo mid-playback never skips or repeats a step ---
  const updateBPM = (value) => {
    const newBPM = Number(value);
    if (!Number.isFinite(newBPM) || newBPM <= 0) return;

    if (isSequencePlaying) {
      const now = performance.now();
      const elapsed = pastLapsedTime + Math.max(0, now - startTime);
      const newTimePerStep =
        ((baseBPMPerOneSecond / newBPM) * 1000 * totalBeats) / totalSteps;
      setPastLapse(elapsed * (timePerStep / newTimePerStep));
      setStartTime(now);
    }
    setBPM(newBPM);
  };

  const toolBarProps = {
    setStartTime,
    setPastLapse,
    setBPM: updateBPM,
    isSequencePlaying,
    startTime,
    BPM,
  };

  const playHeadProps = {
    notesAreaWidthInPixels,
    timePerSequence,
    totalLapsedTime,
  };

  const trackListProps = {
    currentStepID,
    playTrack,
  };

  return (
    <main className="app">
      <header className="app_header">
        <h1 className="app_title">REACT 808 🎹</h1>
        <ToolBar {...toolBarProps} />
      </header>
      <Steps count={totalSteps} />
      <div className="app_content">
        <PlayHead {...playHeadProps} />
        <TrackList {...trackListProps} />
      </div>
      <footer className="app_footer">
        Source code on{" "}
        <a href="https://github.com/PLUSDEVLLC/react808.com">on Github</a>,
        Built by <a href="http://seifi.org/">Joe Seifi</a> using React.js
      </footer>
    </main>
  );
}

export default Board;
