/**
 * @file AudioPlayer.js - The AudioPlayer component.
 */

import React, { useState, useImperativeHandle, forwardRef, useRef, useEffect } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { fetchQueuePlaylist } from '../store/queueSlice';
import { Link } from 'react-router-dom';
import FeatherIcon from 'feather-icons-react';
import { useUniqueId } from '../utils/appUtils';
import { resolveCoverImageURL } from '../utils/queueUtils';
import SleepTimerButton from './SleepTimerButton';
import CastSender from '../utils/castSender';
import config from '../config/config';
import brand from '../brand/brand';

// pull variables from the config object
const restartTime = config.stream.restartTime;
const staleThreshold = config.stream.staleThreshold;
const streamURL = config.stream.url;
const fadeSeconds = config.sleepTimer.fadeSeconds;

// absolute cover URL, since the Cast device can't resolve a relative one
const absoluteURL = (url) => {
  if (!url) return null;
  return url.startsWith('http') ? url : `${brand.siteUrl}${url}`;
};

// shared channel name for cross-tab coordination
const CHANNEL_NAME = 'driftconditions-player';

// Cast and AirPlay icons — same paths as the mobile app (MobileApp/src/modals/MoreModal.js)
const CastIcon = () => (
  <svg viewBox="0 0 24 24" width={20} height={20} fill="currentColor">
    <path d="M0 18.5455v3.2727h3.2727c0-1.811-1.4618-3.2727-3.2727-3.2727zm0-4.3637v2.1818c3.011 0 5.4545 2.4437 5.4545 5.4546h2.1819c0-4.2218-3.4146-7.6364-7.6364-7.6364zm0-4.3636V12c5.4218 0 9.8182 4.3964 9.8182 9.8182H12c0-6.6327-5.3782-12-12-12zm21.8182-7.6364H2.1818C.9818 2.1818 0 3.1636 0 4.3636v3.2728h2.1818V4.3636h19.6364v15.2728h-7.6364v2.1818h7.6364c1.2 0 2.1818-.9818 2.1818-2.1818V4.3636c0-1.2-.9818-2.1818-2.1818-2.1818Z" />
  </svg>
);

const AirPlayIcon = () => (
  <svg viewBox="0 0 24 24" width={20} height={20} fill="currentColor">
    <path d="M3.412 1.32c-1.178 0-1.584.122-2.031.366A2.449 2.449 0 00.365 2.7C.122 3.148 0 3.553 0 4.771v9.137c0 1.178.122 1.585.365 2.031.244.447.57.772 1.016 1.016.406.244.813.365 2.031.365h2.72l1.138-1.34H3.006c-.325.041-.69-.001-1.016-.164-.203-.08-.366-.283-.488-.486-.122-.325-.203-.65-.162-1.016V4.406c-.04-.325 0-.69.162-1.015.081-.203.285-.365.488-.487.325-.122.65-.204 1.016-.164h17.867c.325-.04.69.002 1.016.164.203.082.364.284.486.487.122.324.203.65.162 1.015v9.95c.04.324 0 .69-.162 1.015-.081.203-.283.365-.486.486-.325.122-.65.203-1.016.163h-4.264l1.137 1.341 2.803-.04c1.218 0 1.623-.122 2.07-.366a2.449 2.449 0 001.016-1.016c.243-.406.365-.813.365-2.03V4.77c0-1.218-.122-1.623-.365-2.07a2.449 2.449 0 00-1.016-1.015c-.447-.244-.852-.366-2.07-.366H3.412zm8.451 12.198a.501.501 0 00-.37.187l-7.106 8.162a.465.465 0 00-.123.326.47.47 0 00.488.487h14.293c.122 0 .245-.04.326-.121.203-.163.204-.489.041-.692l-7.107-8.162-.041-.04a.594.594 0 00-.4-.147z" />
  </svg>
);

/**
 * AudioPlayer component to play and manage an audio stream.
 * @param {Object} props - The props object.
 * @param {boolean} props.showBar - Whether the bar player should be shown.
 * @param {boolean} props.isPlaying - Global playing state (from RootLayout).
 * @param {function} props.setIsPlaying - Function to set the playing state.
 * @param {function} props.togglePlayer - Function to toggle play/pause (from RootLayout).
 * @param {Object} ref - The ref object for controlling play/pause from parent.
 * @returns {JSX.Element} - The AudioPlayer component.
 */
const AudioPlayer = forwardRef(({ showBar, isPlaying, setIsPlaying, togglePlayer, sleepTimerEnd, setSleepTimerEnd }, ref) => {
  const [playerKey, setPlayerKey] = useState(0);
  const [airPlayAvailable, setAirPlayAvailable] = useState(false);
  const [castState, setCastState] = useState({ available: false, connected: false });
  const castRef = useRef(null);            // CastSender instance
  const castConnectedRef = useRef(false);  // true while audio belongs to the Cast device
  const castChangeRef = useRef(null);      // latest handler, so the SDK never calls a stale one
  const audioRef = useRef(null);
  const uniqueId = useUniqueId();

  // cross-tab coordination refs
  const channelRef = useRef(null);       // BroadcastChannel instance
  const isActivePlayerRef = useRef(false); // true only in the tab actually playing audio
  const suppressRef = useRef(false);       // suppress handlePause when pausing programmatically
  const transferTimeoutRef = useRef(null); // cancellable timer for tab handoff jitter
  const stoppedAtRef = useRef(null);       // timestamp of last stop, shared across tabs

  // restart the audio element after a delay (used on error or stream end)
  const audioRestart = () => {
    // console.log('Attempting to restart audio stream...');
    setTimeout(() => {
      setPlayerKey(prevKey => prevKey + 1);
    }, restartTime);
  };

  const handleReady = () => {
    // console.log('Player is ready');
  };

  const handleError = (error) => {
    console.error('Error occurred while playing audio:', error);
    isActivePlayerRef.current = false;
    setIsPlaying(false);
    audioRestart();
  };

  // fired by the audio element when playback starts
  const handleStart = () => {
    isActivePlayerRef.current = true;
    setIsPlaying(true);
    channelRef.current?.postMessage({ type: 'play', id: uniqueId });
  };

  // fired by the audio element when playback pauses
  const handlePause = () => {
    // suppress if we paused programmatically in response to a broadcast
    if (suppressRef.current) {
      suppressRef.current = false;
      return;
    }
    // only the active player should broadcast stop
    if (!isActivePlayerRef.current) return;
    // console.log('Playback has paused');
    isActivePlayerRef.current = false;
    setIsPlaying(false);
    stoppedAtRef.current = Date.now();
    channelRef.current?.postMessage({ type: 'stop', id: uniqueId, stoppedAt: stoppedAtRef.current });
  };

  const handleEnded = () => {
    console.log('Playback has ended');
    isActivePlayerRef.current = false;
    setIsPlaying(false);
    audioRestart();
  };

  // silence local audio without triggering a broadcast
  const silenceLocal = () => {
    if (audioRef.current && !audioRef.current.paused) {
      suppressRef.current = true;
      audioRef.current.pause();
    }
  };

  // play the stream, flushing the buffer first if it's been stopped long enough to go stale
  const playStream = () => {
    if (!audioRef.current) return;
    const isStale = stoppedAtRef.current !== null &&
      (Date.now() - stoppedAtRef.current) > staleThreshold;
    if (isStale) {
      audioRef.current.src = '';
      audioRef.current.load();
      audioRef.current.src = streamURL;
    }
    audioRef.current.play();
  };

  // BroadcastChannel: setup and cross-tab message handling
  useEffect(() => {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channelRef.current = channel;

    channel.onmessage = ({ data: { type, id, stoppedAt } }) => {
      if (id === uniqueId) return;

      if (type === 'play') {
        // another tab started — cancel any pending handoff, silence this tab, show playing
        if (transferTimeoutRef.current) {
          clearTimeout(transferTimeoutRef.current);
          transferTimeoutRef.current = null;
        }
        silenceLocal();
        setIsPlaying(true);

      } else if (type === 'stop') {
        // another tab stopped — cancel any pending handoff, silence this tab, show stopped
        if (transferTimeoutRef.current) {
          clearTimeout(transferTimeoutRef.current);
          transferTimeoutRef.current = null;
        }
        stoppedAtRef.current = stoppedAt ?? Date.now();
        silenceLocal();
        setIsPlaying(false);

      } else if (type === 'transfer') {
        // playing tab is closing — schedule a play attempt with random jitter;
        // first tab to start broadcasts 'play', causing all others to cancel.
        // Force stale by setting stoppedAt to epoch: this tab was silenced (paused)
        // while another tab played, so its buffer is always stale regardless of
        // how long ago it last played.
        stoppedAtRef.current = 0;
        transferTimeoutRef.current = setTimeout(() => {
          transferTimeoutRef.current = null;
          playStream();
        }, Math.random() * 150);

      } else if (type === 'query') {
        // new tab asking for current state — respond if we're the active player
        if (isActivePlayerRef.current) {
          channel.postMessage({ type: 'play', id: uniqueId });
        }
      }
    };

    return () => channel.close();
  }, [uniqueId]);

  // signal transfer to open tabs before this tab closes
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (isActivePlayerRef.current) {
        channelRef.current?.postMessage({ type: 'transfer', id: uniqueId });
        suppressRef.current = true; // suppress the browser-triggered handlePause during teardown
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [uniqueId]);

  // query open tabs on mount to establish initial display state without starting audio
  useEffect(() => {
    channelRef.current?.postMessage({ type: 'query', id: uniqueId });
  }, [uniqueId]);

  // Media Session: update OS lock screen / notification with current mix info
  const currentMix = useSelector(state => state.queue.currentMix);
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    if (!isPlaying || !currentMix) {
      navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
      return;
    }
    const coverImageURL = resolveCoverImageURL(currentMix.coverImage);
    const firstClipTitle = currentMix.playlist?.[0]?.title ?? brand.name;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: firstClipTitle,
      artist: brand.name,
      artwork: coverImageURL
        ? [{ src: coverImageURL.startsWith('http') ? coverImageURL : `${brand.siteUrl}${coverImageURL}`, type: 'image/jpeg' }]
        : [],
    });
    navigator.mediaSession.playbackState = 'playing';
  }, [isPlaying, currentMix]);

  // Media Session action handlers — wire to the same imperative interface used by RootLayout
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const handlers = {
      play: () => playStream(),
      pause: () => {
        isActivePlayerRef.current = false;
        setIsPlaying(false);
        stoppedAtRef.current = Date.now();
        channelRef.current?.postMessage({ type: 'stop', id: uniqueId, stoppedAt: stoppedAtRef.current });
        silenceLocal();
      },
      stop: () => {
        isActivePlayerRef.current = false;
        setIsPlaying(false);
        stoppedAtRef.current = Date.now();
        channelRef.current?.postMessage({ type: 'stop', id: uniqueId, stoppedAt: stoppedAtRef.current });
        silenceLocal();
      },
    };
    Object.entries(handlers).forEach(([action, handler]) => {
      navigator.mediaSession.setActionHandler(action, handler);
    });
    return () => {
      ['play', 'pause', 'stop'].forEach(action => {
        navigator.mediaSession.setActionHandler(action, null);
      });
    };
  }, [uniqueId, setIsPlaying]);

  // AirPlay: WebKit-only. Listen for route availability so the button only
  // shows when there's actually something to AirPlay to (Safari convention).
  useEffect(() => {
    const el = audioRef.current;
    if (!el || typeof el.webkitShowPlaybackTargetPicker !== 'function') return;
    const handleAvailabilityChange = (event) => {
      setAirPlayAvailable(event.availability === 'available');
    };
    el.addEventListener('webkitplaybacktargetavailabilitychanged', handleAvailabilityChange);
    return () => el.removeEventListener('webkitplaybacktargetavailabilitychanged', handleAvailabilityChange);
  }, [playerKey]);

  const handleAirPlay = () => {
    audioRef.current?.webkitShowPlaybackTargetPicker?.();
  };

  // Cast: what the device should show for the current mix
  const castMetadata = () => ({
    coverImage: absoluteURL(resolveCoverImageURL(currentMix?.coverImage)),
    tracks: (currentMix?.playlist ?? []).map(clip => clip.title || clip.filename).filter(Boolean),
  });

  // Cast: move the audio to the device on connect, release it on disconnect
  castChangeRef.current = ({ available, connected, resumed }) => {
    setCastState({ available, connected });
    if (connected === castConnectedRef.current) return;
    castConnectedRef.current = connected;
    if (!connected) {
      setIsPlaying(false);
      return;
    }
    const wasPlaying = isActivePlayerRef.current;
    isActivePlayerRef.current = false;
    silenceLocal();
    if (resumed) {
      // rejoined after a page reload: the device is already loaded
      setIsPlaying(castRef.current.isPlaying());
      return;
    }
    setIsPlaying(wasPlaying);
    castRef.current.load({ autoplay: wasPlaying, ...castMetadata() });
  };

  useEffect(() => {
    const sender = new CastSender({
      ...config.cast,
      streamURL,
      contentType: config.stream.contentType,
      title: brand.name,
      onChange: (state) => castChangeRef.current(state),
    });
    castRef.current = sender;
    sender.init();
    return () => sender.dispose();
  }, []);

  useEffect(() => {
    if (castState.connected) castRef.current.sendMetadata(castMetadata());
  }, [currentMix?.mixID, castState.connected]);

  // Cast: check for new mixes ourselves, so the device stays current on any page
  const dispatch = useDispatch();
  useEffect(() => {
    if (!castState.connected) return;
    const check = () => dispatch(fetchQueuePlaylist());
    check();
    const id = setInterval(check, config.cast.queueCheckSeconds * 1000);
    return () => clearInterval(id);
  }, [castState.connected, dispatch]);

  // sleep timer: fade out over the last fadeSeconds, then stop.
  // Uses a Web Worker for the tick so the interval isn't throttled in background tabs
  // (e.g. screen locked) — workers run at full speed regardless of tab visibility.
  useEffect(() => {
    if (!sleepTimerEnd) {
      if (audioRef.current) audioRef.current.volume = 1.0;
      return;
    }
    const workerCode = `setInterval(() => postMessage('tick'), 1000);`;
    const worker = new Worker(URL.createObjectURL(new Blob([workerCode], { type: 'application/javascript' })));
    worker.onmessage = () => {
      const secsLeft = (sleepTimerEnd - Date.now()) / 1000;
      if (secsLeft <= 0) {
        worker.terminate();
        setSleepTimerEnd(null);
        if (audioRef.current) audioRef.current.volume = 1.0;
        isActivePlayerRef.current = false;
        setIsPlaying(false);
        stoppedAtRef.current = Date.now();
        channelRef.current?.postMessage({ type: 'stop', id: uniqueId, stoppedAt: stoppedAtRef.current });
        silenceLocal();
        if (castConnectedRef.current) castRef.current.stop();
      } else if (secsLeft <= fadeSeconds) {
        if (audioRef.current) audioRef.current.volume = secsLeft / fadeSeconds;
      }
    };
    return () => worker.terminate();
  }, [sleepTimerEnd, uniqueId, setIsPlaying, setSleepTimerEnd]);

  // expose play and pause to parent (RootLayout via togglePlayer)
  useImperativeHandle(ref, () => ({
    play: () => {
      if (!castConnectedRef.current) return playStream();
      setIsPlaying(true);
      castRef.current.load({ autoplay: true, ...castMetadata() });
    },
    pause: () => {
      if (castConnectedRef.current) {
        setIsPlaying(false);
        castRef.current.stop();
        return;
      }
      // broadcast stop intent first, then silence local audio
      isActivePlayerRef.current = false;
      setIsPlaying(false);
      stoppedAtRef.current = Date.now();
      channelRef.current?.postMessage({ type: 'stop', id: uniqueId, stoppedAt: stoppedAtRef.current });
      silenceLocal();
    },
  }));

  return (
    <div className={`player text-center ${showBar || isPlaying ? 'visible' : 'hidden'}`}>
      <div className="player-bar">
        <div className={`faux-player ${isPlaying ? 'playing' : ''}`}>
          <div className="audio-overlay" onClick={togglePlayer}>
            <div className="play-button"><FeatherIcon icon="play" /></div>
            <div className="pause-button"><FeatherIcon icon="pause" /></div>
            <div className="text">Listen live</div>
            <div className="play-line"><FeatherIcon icon="circle" /></div>
            <div className="volume"><FeatherIcon icon="volume-2" /></div>
          </div>
        </div>
        <div className="player-actions">
          {castState.available && (
            <button
              className="cast-btn"
              title={castState.connected ? 'Stop casting' : 'Cast'}
              onClick={() => castRef.current.requestSession()}
            >
              <CastIcon />
            </button>
          )}
          {airPlayAvailable && (
            <button className="airplay-btn" title="AirPlay" onClick={handleAirPlay}>
              <AirPlayIcon />
            </button>
          )}
          <Link to="/fullscreen"><FeatherIcon icon="maximize" /></Link>
          <SleepTimerButton sleepTimerEnd={sleepTimerEnd} setSleepTimerEnd={setSleepTimerEnd} isPlaying={isPlaying} onPlay={togglePlayer} />
        </div>
      </div>
      <audio
        ref={audioRef}
        key={playerKey}
        src={streamURL}
        style={{ display: 'none' }}
        onCanPlay={handleReady}
        onPlay={handleStart}
        onPause={handlePause}
        onEnded={handleEnded}
        onError={handleError}
      />
    </div>
  );
});

export default AudioPlayer;
