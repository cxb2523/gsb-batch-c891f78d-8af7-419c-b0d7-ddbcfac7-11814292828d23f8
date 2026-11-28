import React, { useState, useEffect, useCallback, useRef } from 'react';
import type {
  NoteNode,
  WordItem,
  HitJudgment,
  Particle,
  GameStats,
  Settings,
  Difficulty
} from './types/game';
import { getRandomWord } from './data/dictionaries';
import { TRANSLATIONS } from './data/translations';
import { soundEngine } from './services/audio';
import { animationService } from './services/animation';
import {
  getHitWindowProgress,
  getHitWindowPx,
  getLaneX,
  getMissProgress,
  getRhythmLayout,
  progressToY
} from './services/rhythmGeometry.ts';
import {
  TIER_POINTS,
  advanceNotes,
  evaluateRhythmPress,
  markNoteHit
} from './services/rhythmPress.ts';
import { RhythmCanvas } from './components/RhythmCanvas';
import { WordStack } from './components/WordStack';
import { ParagraphView } from './components/ParagraphView';
import { HUD } from './components/HUD';
import { SettingsModal } from './components/SettingsModal';
import { GameOverModal } from './components/GameOverModal';
import { LetterRainCanvas } from './components/LetterRainCanvas';
import { MobileKeyboard } from './components/MobileKeyboard';
import { Play, Globe, Zap, Keyboard, AlignLeft } from 'lucide-react';

export const App: React.FC = () => {
  // Game States
  const [gameState, setGameState] = useState<'menu' | 'playing' | 'paused' | 'gameover'>('menu');
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  // Settings
  const [settings, setSettings] = useState<Settings>({
    language: 'es',
    difficulty: 'easy',
    speed: 1.5,
    sfxVolume: 0.5,
    musicVolume: 0.3,
    soundEnabled: true,
    showMobileKeyboard: false,
    gameMode: 'rhythm'
  });

  // Auto-detect mobile touch screen to enable virtual keyboard by default on mobile
  useEffect(() => {
    if (typeof window !== 'undefined' && (window.innerWidth < 768 || 'ontouchstart' in window)) {
      setSettings(s => ({ ...s, showMobileKeyboard: true }));
    }
  }, []);

  // Game Data
  const [currentWord, setCurrentWord] = useState<WordItem | null>(null);
  const [upcomingWords, setUpcomingWords] = useState<string[]>([]);
  const [notes, setNotes] = useState<NoteNode[]>([]);
  const [judgments, setJudgments] = useState<HitJudgment[]>([]);
  const [particles, setParticles] = useState<Particle[]>([]);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  // Statistics
  const [stats, setStats] = useState<GameStats>({
    score: 0,
    combo: 0,
    maxCombo: 0,
    multiplier: 1,
    perfectCount: 0,
    greatCount: 0,
    goodCount: 0,
    missCount: 0,
    missedWordsCount: 0,
    currentSpeed: 0.7,
    totalLettersTyped: 0,
    correctLettersTyped: 0,
    completedWordsCount: 0,
    level: 1,
    activeDifficulty: 'easy',
    startTime: null,
    wpm: 0,
    accuracy: 100
  });

  const [levelUpInfo, setLevelUpInfo] = useState<{ level: number; difficulty: string } | null>(null);
  const levelUpBannerRef = useRef<HTMLDivElement | null>(null);

  // Keep refs updated for animation frame loop
  const currentWordRef = useRef<WordItem | null>(null);
  const upcomingWordsRef = useRef<string[]>([]);
  const notesRef = useRef<NoteNode[]>([]);
  const gameStateRef = useRef(gameState);
  const statsRef = useRef(stats);

  // Refs are the source of truth for event handlers and the animation loop.
  // They are updated synchronously inside each mutation (see updateStats,
  // setCurrentWord calls, advanceToNextWord...) rather than reassigned during
  // render, which would clobber a fresh value with a one-render-stale state.
  currentWordRef.current = currentWord;
  upcomingWordsRef.current = upcomingWords;
  notesRef.current = notes;
  gameStateRef.current = gameState;

  const hasAdvancedRef = useRef(false);
  // Ids of words whose completion (success or miss) has already been handled.
  // Guarantees a word triggers exactly one advancement even if several state
  // updates land in the same frame.
  const resolvedWordIdsRef = useRef<Set<string>>(new Set());
  // Ids of notes already scored by a key press. Marks synchronously on press
  // so rapid repeated key events cannot score the same letter twice.
  const scoredNoteIdsRef = useRef<Set<string>>(new Set());
  // Test-only freeze flag (driven through the debug API) that stops notes
  // from falling so automated tests can pin a note at a chosen position.
  const frozenRef = useRef(false);

  // Single funnel for stats mutations. Updating statsRef synchronously inside
  // the functional updater means any handler that runs later in the same tick
  // (e.g. the next key event in a rapid burst, or the animation frame) reads
  // the already-updated combo/score instead of a one-render-stale snapshot.
  const updateStats = useCallback(
    (updater: (prev: GameStats) => GameStats) => {
      setStats(prev => {
        const next = updater(prev);
        statsRef.current = next;
        return next;
      });
    },
    []
  );

  // Auto-detect mobile touch screen on mount
  useEffect(() => {
    const isMobile = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    if (isMobile) {
      setSettings(s => ({ ...s, showMobileKeyboard: true }));
    }
  }, []);

  // Update sound engine settings
  useEffect(() => {
    soundEngine.setEnabled(settings.soundEnabled);
    soundEngine.setSfxVolume(settings.sfxVolume);
    soundEngine.setMusicVolume(settings.musicVolume);
  }, [settings]);

  // Monotonic counter so words/notes spawned in the same millisecond still
  // get unique ids (rapid word completion can spawn several per frame).
  const idCounterRef = useRef(0);
  const nextId = () => {
    idCounterRef.current += 1;
    return idCounterRef.current;
  };

  // Spawn notes for a new word
  const spawnWordNotes = useCallback((wordText: string, wordId: string) => {
    const newNotes: NoteNode[] = [];
    const numLanes = 4;

    for (let i = 0; i < wordText.length; i++) {
      const char = wordText[i];
      const laneIndex = (i * 1 + Math.floor(Math.random() * 2)) % numLanes;
      const initialProgress = -0.18 * i;

      newNotes.push({
        id: `${wordId}-${i}-${nextId()}`,
        char: char.toLowerCase(),
        wordId,
        charIndex: i,
        laneIndex,
        progress: initialProgress,
        x: 0,
        y: 0,
        hit: false,
        missed: false
      });
    }

    setNotes(newNotes);
    notesRef.current = newNotes;
  }, []);

  // Advance to next word in queue
  const advanceToNextWord = useCallback((diff?: Difficulty) => {
    const activeDiff = diff || statsRef.current.activeDifficulty || 'easy';
    const queue = upcomingWordsRef.current;

    const nextWordText = queue[0] || getRandomWord(settings.language, activeDiff);
    const newUpcoming = [
      ...queue.slice(1),
      getRandomWord(settings.language, activeDiff)
    ];
    const newWordId = `word-${nextId()}`;

    const newWordItem: WordItem = {
      id: newWordId,
      text: nextWordText,
      typedIndex: 0,
      isCompleted: false
    };

    setCurrentWord(newWordItem);
    currentWordRef.current = newWordItem;
    setUpcomingWords(newUpcoming);
    upcomingWordsRef.current = newUpcoming;

    // New word: reset per-word guards so its letters can be scored and the
    // word itself can complete exactly once.
    hasAdvancedRef.current = false;
    scoredNoteIdsRef.current.clear();

    spawnWordNotes(nextWordText, newWordId);
  }, [settings.language, spawnWordNotes]);

  // Handle Word Completion & Level Progression Logic
  const handleWordCompleted = useCallback((wasSuccess: boolean) => {
    const word = currentWordRef.current;
    if (!word) return;

    // Idempotency: a single word can only complete (and advance) once.
    if (resolvedWordIdsRef.current.has(word.id)) return;
    resolvedWordIdsRef.current.add(word.id);

    const currentCompleted = statsRef.current.completedWordsCount || 0;

    if (wasSuccess) {
      const newCompletedWords = currentCompleted + 1;
      let newLevel = 1;
      let newDifficulty: Difficulty = 'easy';
      let newSpeed = 0.7;

      if (newCompletedWords >= 18) {
        newLevel = 4;
        newDifficulty = 'expert';
        newSpeed = 1.85;
      } else if (newCompletedWords >= 10) {
        newLevel = 3;
        newDifficulty = 'hard';
        newSpeed = 1.45;
      } else if (newCompletedWords >= 4) {
        newLevel = 2;
        newDifficulty = 'medium';
        newSpeed = 1.05;
      } else {
        newLevel = 1;
        newDifficulty = 'easy';
        newSpeed = Math.min(1.0, 0.7 + newCompletedWords * 0.08);
      }

      const prevLevel = statsRef.current.level || 1;

      if (newLevel > prevLevel) {
        soundEngine.playComboUp(4);
        setLevelUpInfo({ level: newLevel, difficulty: newDifficulty });
        setTimeout(() => {
          animationService.animateLevelUpBanner(levelUpBannerRef.current);
        }, 30);
      }

      updateStats(s => ({
        ...s,
        completedWordsCount: newCompletedWords,
        level: newLevel,
        activeDifficulty: newDifficulty,
        currentSpeed: newSpeed
      }));

      setTimeout(() => {
        advanceToNextWord(newDifficulty);
        hasAdvancedRef.current = false;
      }, 20);
    } else {
      // Word missed (fell past strike line)
      soundEngine.playHit('MISS');
      updateStats(s => {
        const newMissedWords = (s.missedWordsCount || 0) + 1;
        if (newMissedWords >= 3) {
          setTimeout(() => setGameState('gameover'), 50);
        }
        return {
          ...s,
          combo: 0,
          multiplier: 1,
          missCount: s.missCount + 1,
          missedWordsCount: newMissedWords
        };
      });

      setTimeout(() => {
        advanceToNextWord(statsRef.current.activeDifficulty || 'easy');
        hasAdvancedRef.current = false;
      }, 20);
    }
  }, [advanceToNextWord, updateStats]);

  // Start / Restart Game Round
  const startNewGame = useCallback(() => {
    const firstWordText = getRandomWord(settings.language, 'easy');
    const firstWordId = `word-${nextId()}`;

    const queue: string[] = [];
    for (let i = 0; i < 6; i++) {
      queue.push(getRandomWord(settings.language, 'easy'));
    }

    const firstWordItem: WordItem = {
      id: firstWordId,
      text: firstWordText,
      typedIndex: 0,
      isCompleted: false
    };

    setCurrentWord(firstWordItem);
    currentWordRef.current = firstWordItem;

    setUpcomingWords(queue);
    upcomingWordsRef.current = queue;

    spawnWordNotes(firstWordText, firstWordId);

    hasAdvancedRef.current = false;
    resolvedWordIdsRef.current.clear();
    scoredNoteIdsRef.current.clear();
    setLevelUpInfo(null);

    const freshStats: GameStats = {
      score: 0,
      combo: 0,
      maxCombo: 0,
      multiplier: 1,
      perfectCount: 0,
      greatCount: 0,
      goodCount: 0,
      missCount: 0,
      missedWordsCount: 0,
      currentSpeed: 0.7,
      totalLettersTyped: 0,
      correctLettersTyped: 0,
      completedWordsCount: 0,
      level: 1,
      activeDifficulty: 'easy',
      startTime: Date.now(),
      wpm: 0,
      accuracy: 100
    };
    statsRef.current = freshStats;
    setStats(freshStats);

    setJudgments([]);
    setParticles([]);
    setGameState('playing');
  }, [settings.language, spawnWordNotes]);

  // Create Spark Explosion Particles
  const spawnParticles = (x: number, y: number, color: string) => {
    const newParticles: Particle[] = [];
    for (let i = 0; i < 18; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 2 + Math.random() * 6;
      newParticles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        color,
        radius: 2.5 + Math.random() * 3.5,
        alpha: 1.0,
        life: 0,
        maxLife: 20 + Math.random() * 15
      });
    }
    setParticles(prev => [...prev, ...newParticles]);
  };

  // Main Animation Loop
  useEffect(() => {
    if (gameState !== 'playing' || settings.gameMode !== 'rhythm') return;

    let animId: number;
    let lastTime = performance.now();
    let lastWpmUpdateMs = 0;

    const update = (now: number) => {
      if (gameStateRef.current !== 'playing' || settings.gameMode !== 'rhythm') return;

      const delta = (now - lastTime) / 1000;
      lastTime = now;

      // Test freeze: the automation harness owns note positions in this mode,
      // so the simulation must not move or rebuild them. Miss/word checks are
      // irrelevant while frozen; particles and judgments still update.
      if (frozenRef.current) {
        setParticles(prev =>
          prev
            .map(p => ({
              ...p,
              x: p.x + p.vx,
              y: p.y + p.vy,
              alpha: 1 - p.life / p.maxLife,
              life: p.life + 1
            }))
            .filter(p => p.life < p.maxLife)
        );
        setJudgments(prev => prev.filter(j => Date.now() - j.timestamp < 900));
        animId = requestAnimationFrame(update);
        return;
      }

      // Falling speed multiplier based on progressive currentSpeed (starts at 0.7, caps at 1.85)
      const currentSpeedMultiplier = (statsRef.current.currentSpeed || 0.7) * 0.45;
      // Geometry shared with the canvas renderer; follows resize and the
      // mobile-keyboard strike-line shift automatically.
      const layout = getRhythmLayout();

      // 1. Move all notes downwards (miss line comes from the same geometry
      //    as the hit window, so a note is auto-missed right when it visibly
      //    leaves the target ring area).
      const { notes: movedNotes } = advanceNotes(
        notesRef.current,
        delta,
        currentSpeedMultiplier,
        layout
      );

      // 2. Assign every note's screen position here, in the single source of
      //    truth (the notes array), using the SAME geometry helpers the canvas
      //    renderer uses. The canvas therefore never mutates note objects and
      //    input/judgment logic reads exactly the coordinates that are drawn.
      const advancedNotes = layout.height
        ? movedNotes.map(note => ({
            ...note,
            x: getLaneX(layout, note.laneIndex),
            y: progressToY(note.progress, layout)
          }))
        : movedNotes;
      notesRef.current = advancedNotes;
      setNotes(advancedNotes);

      // 3. Check active word letter progression & automatic advance if missed.
      //    Read everything from refs so multiple updates in one frame cannot
      //    trigger the advancement twice.
      const currWord = currentWordRef.current;
      let wordWasMissed = false;
      if (currWord) {
        const targetNote = advancedNotes.find(n => n.charIndex === currWord.typedIndex);
        const missProgress = layout.height ? getMissProgress(layout) : 1.15;
        if (targetNote && (targetNote.missed || targetNote.progress > missProgress)) {
          wordWasMissed = true;
        }

        const wordNotes = advancedNotes.filter(n => n.wordId === currWord.id);
        if (wordNotes.length > 0 && wordNotes.every(n => n.hit || n.missed)) {
          if (currWord.typedIndex < currWord.text.length) {
            wordWasMissed = true;
          }
        }
      }

      // 4. Handle Word Missed Advancement (guarded twice: frame flag + word id)
      if (wordWasMissed && !hasAdvancedRef.current) {
        hasAdvancedRef.current = true;
        handleWordCompleted(false);
      }

      // 4. Update Particles
      setParticles(prev =>
        prev
          .map(p => ({
            ...p,
            x: p.x + p.vx,
            y: p.y + p.vy,
            alpha: 1 - p.life / p.maxLife,
            life: p.life + 1
          }))
          .filter(p => p.life < p.maxLife)
      );

      // 5. Clean up expired judgments
      setJudgments(prev => prev.filter(j => Date.now() - j.timestamp < 900));

      // 6. Real-time WPM Calculation (throttled to ~1 Hz and read from the
      //    latest ref so the per-frame update can never overwrite a combo or
      //    score that a key press applied between frames).
      const nowMs = Date.now();
      if (nowMs - lastWpmUpdateMs >= 1000) {
        lastWpmUpdateMs = nowMs;
        const latest = statsRef.current;
        if (latest.startTime) {
          const elapsedMins = (nowMs - latest.startTime) / 60000;
          if (elapsedMins > 0) {
            const currentWpm = Math.round((latest.correctLettersTyped / 5) / elapsedMins);
            if (currentWpm !== latest.wpm) {
              updateStats(s => ({ ...s, wpm: currentWpm }));
            }
          }
        }
      }

      animId = requestAnimationFrame(update);
    };

    animId = requestAnimationFrame(update);
    return () => cancelAnimationFrame(animId);
  }, [gameState, settings.gameMode, handleWordCompleted, updateStats]);

  // Handle Input Keypress with geometry-based strike line timing.
  // All reads come from refs and the scored-note guard flips synchronously,
  // so N rapid presses on the same letter resolve that letter exactly once.
  const handleKeyPress = useCallback(
    (pressedChar: string) => {
      if (gameStateRef.current !== 'playing' || settings.gameMode !== 'rhythm') return;

      const word = currentWordRef.current;
      if (!word || hasAdvancedRef.current) return;
      if (resolvedWordIdsRef.current.has(word.id)) return;

      const layout = getRhythmLayout();
      const liveNotes = notesRef.current;

      const outcome = evaluateRhythmPress({
        pressedChar,
        targetCharIndex: word.typedIndex,
        notes: liveNotes,
        layout
      });

      if (outcome.kind === 'NO_TARGET') return;

      const note = outcome.note;
      if (!note) return;

      // Timing misses (note visibly outside the ring): combo reset, no
      // progression, no life lost. Visible position drives the label.
      if (outcome.kind === 'EARLY' || outcome.kind === 'LATE') {
        soundEngine.playHit('MISS');
        setJudgments(j => [
          ...j,
          {
            id: `timing-${note.id}-${Date.now()}`,
            type: 'MISS',
            x: outcome.x || window.innerWidth / 2,
            y: outcome.y || window.innerHeight * 0.72,
            timestamp: Date.now(),
            text: outcome.kind === 'EARLY' ? 'TEMPRANO' : 'TARDE',
            color: '#f59e0b'
          }
        ]);
        updateStats(s => ({
          ...s,
          combo: 0,
          multiplier: 1,
          missCount: s.missCount + 1
        }));
        return; // REJECT KEYPRESS - DO NOT ADVANCE!
      }

      if (outcome.kind === 'WRONG_KEY') {
        // Wrong key inside the window: resets combo & multiplier, no life lost.
        soundEngine.playHit('MISS');
        updateStats(s => {
          const newTotal = s.totalLettersTyped + 1;
          const newAcc = (s.correctLettersTyped / newTotal) * 100;

          return {
            ...s,
            combo: 0,
            multiplier: 1,
            missCount: s.missCount + 1,
            totalLettersTyped: newTotal,
            accuracy: newAcc
          };
        });
        return;
      }

      // HIT path — guard first, synchronously, before any state update so a
      // burst of key events in the same frame cannot double-score the note.
      if (scoredNoteIdsRef.current.has(note.id)) return;
      scoredNoteIdsRef.current.add(note.id);

      const tier = outcome.tier || 'GOOD';
      const points = TIER_POINTS[tier];
      const color = tier === 'PERFECT' ? '#f59e0b' : tier === 'GREAT' ? '#06b6d4' : '#10b981';

      soundEngine.playKeyPress();

      // Mark note as hit once, in both the ref (immediately visible to later
      // synchronous key events) and React state.
      const updatedNotes = markNoteHit(notesRef.current, note.id);
      notesRef.current = updatedNotes;
      setNotes(updatedNotes);
      spawnParticles(outcome.x, outcome.y, color);

      // Update Stats & Combo exactly once for this note.
      updateStats(s => {
        const newCombo = s.combo + 1;
        const newMaxCombo = Math.max(s.maxCombo, newCombo);
        const newMultiplier = Math.min(4, 1 + Math.floor(newCombo / 10));
        const earnedScore = points * newMultiplier;

        if (newMultiplier > s.multiplier) {
          soundEngine.playComboUp(newMultiplier);
        } else {
          soundEngine.playHit(tier, newCombo);
        }

        const newTotal = s.totalLettersTyped + 1;
        const newCorrect = s.correctLettersTyped + 1;
        const newAcc = (newCorrect / newTotal) * 100;

        return {
          ...s,
          score: s.score + earnedScore,
          combo: newCombo,
          maxCombo: newMaxCombo,
          multiplier: newMultiplier,
          perfectCount: s.perfectCount + (tier === 'PERFECT' ? 1 : 0),
          greatCount: s.greatCount + (tier === 'GREAT' ? 1 : 0),
          goodCount: s.goodCount + (tier === 'GOOD' ? 1 : 0),
          totalLettersTyped: newTotal,
          correctLettersTyped: newCorrect,
          accuracy: newAcc
        };
      });

      // Add Judgment Text
      setJudgments(j => [
        ...j,
        {
          id: `hit-${note.id}`,
          type: tier,
          x: outcome.x,
          y: outcome.y,
          timestamp: Date.now(),
          text: tier,
          color
        }
      ]);

      // Advance Word Progress exactly once per letter.
      const nextTypedIndex = word.typedIndex + 1;

      if (nextTypedIndex >= word.text.length) {
        hasAdvancedRef.current = true;
        handleWordCompleted(true);
      } else {
        const updatedWord = { ...word, typedIndex: nextTypedIndex };
        setCurrentWord(updatedWord);
        currentWordRef.current = updatedWord;
      }
    },
    [settings.gameMode, handleWordCompleted, updateStats]
  );

  // Physical Keyboard Listener
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (gameState !== 'playing') return;
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        handleKeyPress(e.key);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [gameState, handleKeyPress]);

  const paragraphKeyHandlerRef = useRef<((char: string) => void) | null>(null);

  const targetChar = currentWord ? currentWord.text[currentWord.typedIndex] || null : null;

  const handleMobileKeyPress = (char: string) => {
    if (settings.gameMode === 'paragraph' && paragraphKeyHandlerRef.current) {
      paragraphKeyHandlerRef.current(char);
    } else {
      handleKeyPress(char);
    }
  };

  const t = TRANSLATIONS[settings.language];

  // GSAP Menu Entrance Animation
  useEffect(() => {
    if (gameState === 'menu') {
      animationService.animateMenuEntrance(menuContainerRef.current);
    }
  }, [gameState]);

  // Debug/automation hook used by the browser acceptance tests (CDP). It only
  // exposes state snapshots and controlled mutations; production play never
  // touches it. All values come from the same refs the game logic uses.
  useEffect(() => {
    const debugApi = {
      snapshot: () => {
        const layout = getRhythmLayout();
        return {
          word: currentWordRef.current
            ? { ...currentWordRef.current }
            : null,
          notes: notesRef.current.map(n => ({ ...n })),
          stats: { ...statsRef.current },
          judgments,
          layout: (() => {
            const windowBounds = getHitWindowProgress(layout);
            return {
              ...layout,
              strikeRatio: layout.hasMobileKeyboard ? 0.5 : 0.72,
              strikeY: layout.height * (layout.hasMobileKeyboard ? 0.5 : 0.72),
              hitWindow: {
                min: windowBounds.min,
                max: windowBounds.max,
                px: getHitWindowPx(layout)
              }
            };
          })()
        };
      },
      setNoteProgress: (charIndex: number, progress: number) => {
        const layout = getRhythmLayout();
        const updated = notesRef.current.map(n => {
          // Allow repositioning any non-missed note, including ones already
          // hit, so tests can pin the currently active letter precisely.
          if (n.charIndex !== charIndex || n.missed) return n;
          return layout.height
            ? {
                ...n,
                progress,
                x: getLaneX(layout, n.laneIndex),
                y: progressToY(progress, layout)
              }
            : { ...n, progress };
        });
        notesRef.current = updated;
        setNotes(updated);
      },
      setMobileKeyboard: (on: boolean) => {
        setSettings(s => ({ ...s, showMobileKeyboard: !!on }));
      },
      // Test-only: freeze note falling so fixtures stay at a chosen progress.
      setFrozen: (frozen: boolean) => {
        frozenRef.current = !!frozen;
      },
      start: () => {
        frozenRef.current = false;
        startNewGame();
      }
    };
    (window as unknown as { __RHYTHM_DEBUG__?: unknown }).__RHYTHM_DEBUG__ = debugApi;
    return () => {
      delete (window as unknown as { __RHYTHM_DEBUG__?: unknown }).__RHYTHM_DEBUG__;
    };
  }, [judgments, startNewGame]);

  return (
    <div className="w-screen h-screen flex flex-col bg-slate-950 text-white font-sans overflow-hidden select-none">
      {/* 1. Main Landing Menu View */}
      {gameState === 'menu' && (
        <div className="relative flex-1 flex flex-col items-center justify-center p-6 bg-gradient-to-b from-slate-950 via-zinc-950 to-neutral-950 overflow-hidden">
          {/* Gentle ambient letter rain in background */}
          <LetterRainCanvas density={40} speedMultiplier={0.9} />

          <div
            ref={menuContainerRef}
            className="max-w-md w-full bg-zinc-900/95 border border-zinc-800 rounded-3xl p-5 sm:p-8 shadow-2xl backdrop-blur-xl text-center space-y-4 sm:space-y-6 z-10 relative max-h-[92vh] overflow-y-auto"
          >
            {/* Project Logo Image */}
            <div className="animate-gsap-item flex justify-center mb-0.5 sm:mb-1">
              <img
                src="/Logo.png"
                alt="TypeRush Logo"
                className="w-20 sm:w-32 h-auto max-h-28 sm:max-h-32 object-contain drop-shadow-[0_0_25px_rgba(245,158,11,0.6)] hover:scale-105 transition-transform duration-300"
              />
            </div>

            <div className="animate-gsap-item inline-flex items-center gap-1.5 px-3 py-1 sm:px-4 sm:py-1.5 rounded-full bg-amber-500/20 border border-amber-500/40 text-amber-400 text-[10px] sm:text-xs font-mono font-bold uppercase">
              <Zap className="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-amber-400" /> {t.menuBadge}
            </div>

            <p className="animate-gsap-item text-zinc-400 text-xs sm:text-sm font-mono leading-relaxed">
              {t.menuDescription}
            </p>

            {/* Game Mode Picker Tabs on Main Menu */}
            <div className="animate-gsap-item grid grid-cols-2 gap-1.5 sm:gap-2 bg-zinc-950/80 p-1 sm:p-1.5 rounded-xl sm:rounded-2xl border border-zinc-800">
              <button
                onClick={() => setSettings(s => ({ ...s, gameMode: 'rhythm' }))}
                className={`py-2 px-2.5 sm:py-2.5 sm:px-3 rounded-lg sm:rounded-xl font-mono text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                  settings.gameMode === 'rhythm'
                    ? 'bg-amber-500 text-black shadow-md'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Zap className="w-3.5 h-3.5" /> {t.modeTypeRush}
              </button>

              <button
                onClick={() => setSettings(s => ({ ...s, gameMode: 'paragraph' }))}
                className={`py-2 px-2.5 sm:py-2.5 sm:px-3 rounded-lg sm:rounded-xl font-mono text-[11px] sm:text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                  settings.gameMode === 'paragraph'
                    ? 'bg-amber-500 text-black shadow-md'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <AlignLeft className="w-3.5 h-3.5" /> {t.modeWordSprint}
              </button>
            </div>

            <div className="animate-gsap-item grid grid-cols-2 gap-2 sm:gap-3 pt-0.5 sm:pt-1">
              <button
                onClick={() => setSettings(s => ({ ...s, language: s.language === 'es' ? 'en' : 'es' }))}
                className="py-2.5 px-3 sm:py-3 sm:px-4 rounded-xl sm:rounded-2xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs sm:text-sm font-mono font-bold flex items-center justify-center gap-1.5 sm:gap-2 transition-all"
              >
                <Globe className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-amber-400" />
                {t.languageName}
              </button>

              <button
                onClick={() => setIsSettingsOpen(true)}
                className="py-2.5 px-3 sm:py-3 sm:px-4 rounded-xl sm:rounded-2xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs sm:text-sm font-mono font-bold flex items-center justify-center gap-1.5 sm:gap-2 transition-all"
              >
                <Keyboard className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-cyan-400" />
                {t.options}
              </button>
            </div>

            <div className="flex justify-center pt-1 sm:pt-2">
              <button
                onClick={startNewGame}
                className="animate-gsap-item px-8 py-2.5 sm:px-10 sm:py-3.5 bg-gradient-to-r from-amber-500 via-yellow-500 to-amber-600 text-black font-mono font-black text-base sm:text-lg rounded-xl sm:rounded-2xl shadow-xl hover:scale-[1.03] active:scale-95 transition-all inline-flex items-center justify-center gap-2 sm:gap-2.5 uppercase tracking-wider"
              >
                <Play className="w-4 h-4 sm:w-5 sm:h-5 fill-black" /> {t.start}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. Active Game Screen */}
      {(gameState === 'playing' || gameState === 'paused') && (
        <div className="relative flex-1 w-full h-full overflow-hidden bg-slate-950">
          {/* Level Up Notification Banner */}
          {levelUpInfo && (
            <div className="absolute top-16 sm:top-20 left-1/2 -translate-x-1/2 z-50 pointer-events-none w-auto max-w-[92vw]">
              <div
                ref={levelUpBannerRef}
                className="bg-gradient-to-r from-amber-500 via-yellow-400 to-amber-600 border-2 border-yellow-200 text-black px-3.5 py-1.5 sm:px-6 sm:py-2.5 rounded-xl sm:rounded-2xl shadow-2xl flex items-center gap-2 sm:gap-3 backdrop-blur-md"
              >
                <Zap className="w-4 h-4 sm:w-6 sm:h-6 fill-black animate-bounce shrink-0" />
                <div className="text-center">
                  <div className="text-xs sm:text-base font-black font-mono tracking-wider uppercase whitespace-nowrap">
                    {t.levelUpTitle} &bull; {t.levelLabel} {levelUpInfo.level}
                  </div>
                  <div className="text-[10px] sm:text-xs font-mono font-bold text-zinc-900 leading-tight">
                    {t.levelUpDesc}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Top HUD */}
          <HUD
            stats={stats}
            settings={settings}
            isPaused={gameState === 'paused'}
            onTogglePause={() => setGameState(g => (g === 'playing' ? 'paused' : 'playing'))}
            onOpenSettings={() => setIsSettingsOpen(true)}
            onRestart={startNewGame}
          />

          {/* Render Mode Content */}
          {settings.gameMode === 'paragraph' ? (
            <ParagraphView
              settings={settings}
              stats={stats}
              isPaused={gameState === 'paused'}
              onUpdateStats={updateStats}
              onCompleteRound={(bonus) => {
                updateStats(s => ({
                  ...s,
                  score: s.score + bonus,
                  completedParagraphs: (s.completedParagraphs || 0) + 1
                }));
              }}
              onTimeOut={() => setGameState('gameover')}
              onKeyPressRegister={(handler) => {
                paragraphKeyHandlerRef.current = handler;
              }}
            />
          ) : (
            <>
              {/* Rhythm Lane Canvas Container (Fills screen) */}
              <div className="w-full h-full">
                <RhythmCanvas
                  notes={notes}
                  judgments={judgments}
                  particles={particles}
                  combo={stats.combo}
                  hasMobileKeyboard={settings.showMobileKeyboard}
                />
              </div>

              {/* Bottom Word Stack (Floating overlay at bottom center) */}
              <WordStack
                currentWord={currentWord}
                upcomingWords={upcomingWords}
                hasMobileKeyboard={settings.showMobileKeyboard}
              />
            </>
          )}

          {/* Optional Mobile Touch Virtual Keyboard */}
          {settings.showMobileKeyboard && (
            <div className="absolute bottom-0 left-0 right-0 z-40">
              <MobileKeyboard
                targetChar={targetChar}
                onKeyPress={handleMobileKeyPress}
                language={settings.language}
                showExtraKeys={settings.gameMode === 'paragraph'}
              />
            </div>
          )}
        </div>
      )}

      {/* 3. Settings Modal */}
      {isSettingsOpen && (
        <SettingsModal
          settings={settings}
          onUpdateSettings={newS => setSettings(s => ({ ...s, ...newS }))}
          onClose={() => setIsSettingsOpen(false)}
        />
      )}

      {/* 4. Game Over Modal */}
      {gameState === 'gameover' && (
        <GameOverModal
          stats={stats}
          language={settings.language}
          onRestart={startNewGame}
          onGoToMenu={() => setGameState('menu')}
        />
      )}
    </div>
  );
};

export default App;
