import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const DEFAULT_FALLBACK_ICE = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

function describeMediaError(err, kind) {
  const label = kind === 'video' ? 'camera' : 'microphone';
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return `${label[0].toUpperCase() + label.slice(1)} permission was denied. Allow access in your browser settings and try again.`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return `No ${label} was found on this device.`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `Your ${label} is busy or in use by another application.`;
  }
  if (name === 'SecurityError') {
    return `Browser security policy blocked ${label} access (requires HTTPS or localhost).`;
  }
  return err?.message || `Could not start ${label}.`;
}

/**
 * Manages a 1-on-1 WebRTC audio/video call signalled over the existing Study Room Socket.IO connection.
 *
 * Guarantees:
 * - Never connects an RTCPeerConnection or plays partner audio/video until the user explicitly clicks Join.
 * - Camera and microphone are OFF by default (even after clicking Join or refreshing the page).
 * - Turning camera or mic off stops the underlying MediaStreamTrack so hardware LEDs turn off immediately.
 * - Nothing is recorded or stored anywhere.
 * - All tracks and RTCPeerConnection are closed cleanly on Leave call, guest removal, kick, delete, unmount, or pagehide.
 */
export function useStudyCall({
  socket,
  roomCode,
  role,
  userId,
  rtcConfig,
  initialCallPeers = [],
}) {
  const [inCall, setInCall] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [callPeers, setCallPeers] = useState(initialCallPeers);
  const [callStatus, setCallStatus] = useState('idle'); // 'idle' | 'waiting' | 'connecting' | 'connected' | 'reconnecting'
  const [callError, setCallError] = useState('');
  const [callNotice, setCallNotice] = useState('');
  const [localVideoStream, setLocalVideoStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);

  const inCallRef = useRef(false);
  const micOnRef = useRef(false);
  const camOnRef = useRef(false);
  const roleRef = useRef(role);
  const roomCodeRef = useRef(roomCode);
  const socketRef = useRef(socket);
  const rtcConfigRef = useRef(rtcConfig);

  const pcRef = useRef(null);
  const audioTransceiverRef = useRef(null);
  const videoTransceiverRef = useRef(null);
  const localAudioTrackRef = useRef(null);
  const localVideoTrackRef = useRef(null);
  const remoteMediaStreamRef = useRef(null);
  const queuedIceRef = useRef([]);
  const iceRestartTimerRef = useRef(null);
  const callPeersRef = useRef(initialCallPeers);

  useEffect(() => {
    roleRef.current = role;
  }, [role]);

  useEffect(() => {
    roomCodeRef.current = roomCode;
  }, [roomCode]);

  useEffect(() => {
    socketRef.current = socket;
  }, [socket]);

  useEffect(() => {
    rtcConfigRef.current = rtcConfig;
  }, [rtcConfig]);

  useEffect(() => {
    if (Array.isArray(initialCallPeers)) {
      callPeersRef.current = initialCallPeers;
      setCallPeers(initialCallPeers);
    }
  }, [initialCallPeers]);

  const partnerPeer = useMemo(
    () => callPeers.find((p) => p.userId !== userId) || null,
    [callPeers, userId]
  );

  const stopLocalTrack = useCallback((kind) => {
    if (kind === 'audio' && localAudioTrackRef.current) {
      try {
        localAudioTrackRef.current.onended = null;
        localAudioTrackRef.current.stop();
      } catch {
        // Ignore already-stopped track errors
      }
      localAudioTrackRef.current = null;
      micOnRef.current = false;
      setMicOn(false);
    }
    if (kind === 'video' && localVideoTrackRef.current) {
      try {
        localVideoTrackRef.current.onended = null;
        localVideoTrackRef.current.stop();
      } catch {
        // Ignore already-stopped track errors
      }
      localVideoTrackRef.current = null;
      camOnRef.current = false;
      setCamOn(false);
      setLocalVideoStream(null);
    }
  }, []);

  const closePeerConnection = useCallback(() => {
    if (iceRestartTimerRef.current) {
      clearTimeout(iceRestartTimerRef.current);
      iceRestartTimerRef.current = null;
    }
    queuedIceRef.current = [];
    audioTransceiverRef.current = null;
    videoTransceiverRef.current = null;
    remoteMediaStreamRef.current = null;
    setRemoteStream(null);

    if (pcRef.current) {
      try {
        pcRef.current.onicecandidate = null;
        pcRef.current.ontrack = null;
        pcRef.current.oniceconnectionstatechange = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // Ignore close errors
      }
      pcRef.current = null;
    }
  }, []);

  /**
   * Immediately terminates the call in THIS browser (stops mic/cam tracks and
   * closes RTCPeerConnection) without relying on the partner's browser.
   */
  const endCallLocal = useCallback(
    (notice = '', { emitLeave = false, clearPeers = false } = {}) => {
      const wasInCall = inCallRef.current;
      inCallRef.current = false;
      setInCall(false);
      stopLocalTrack('audio');
      stopLocalTrack('video');
      closePeerConnection();
      setCallStatus('idle');
      setCallError('');
      if (clearPeers) {
        callPeersRef.current = [];
        setCallPeers([]);
      }
      if (notice) {
        setCallNotice(notice);
      }
      if (emitLeave && wasInCall && socketRef.current?.connected && roomCodeRef.current) {
        socketRef.current.emit('call:leave', { roomCode: roomCodeRef.current });
      }
    },
    [closePeerConnection, stopLocalTrack]
  );

  const emitSignal = useCallback((payload, onRateLimited) => {
    const activeSocket = socketRef.current;
    if (!activeSocket?.connected || !inCallRef.current || !roomCodeRef.current) {
      return;
    }
    activeSocket.emit(
      'webrtc:signal',
      {
        roomCode: roomCodeRef.current,
        ...payload,
      },
      (ack) => {
        if (ack && !ack.ok) {
          if (ack.code === 'RATE_LIMITED') {
            onRateLimited?.(ack.retryAfterMs);
          } else if (ack.message) {
            setCallError(ack.message);
          }
        }
      }
    );
  }, []);

  const scheduleIceRestart = useCallback(
    (delayMs = 800) => {
      if (!inCallRef.current) return;
      if (iceRestartTimerRef.current) return;
      const waitMs = Math.min(Math.max(Number(delayMs) || 800, 300), 5000);
      iceRestartTimerRef.current = setTimeout(async () => {
        iceRestartTimerRef.current = null;
        if (!inCallRef.current || !pcRef.current) return;
        // Host drives renegotiation / ICE restart cleanly with zero glare
        if (roleRef.current === 'host') {
          try {
            const pc = pcRef.current;
            const offer = await pc.createOffer({ iceRestart: true });
            await pc.setLocalDescription(offer);
            emitSignal({
              type: 'offer',
              sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
            });
            setCallError('');
          } catch {
            // Keep existing error banner if restart fails
          }
        }
      }, waitMs);
    },
    [emitSignal]
  );

  const handleRateLimitedSignal = useCallback(
    (retryAfterMs) => {
      setCallError(
        'Call signaling hit the burst limit — retrying connection automatically.'
      );
      scheduleIceRestart(retryAfterMs || 1000);
    },
    [scheduleIceRestart]
  );

  const createPeerConnection = useCallback(() => {
    closePeerConnection();
    if (typeof RTCPeerConnection === 'undefined') {
      setCallError('WebRTC is not supported in this browser.');
      return null;
    }

    const iceServers =
      Array.isArray(rtcConfigRef.current?.iceServers) &&
      rtcConfigRef.current.iceServers.length > 0
        ? rtcConfigRef.current.iceServers
        : DEFAULT_FALLBACK_ICE;

    const pc = new RTCPeerConnection({ iceServers });
    pcRef.current = pc;

    const remote = new MediaStream();
    remoteMediaStreamRef.current = remote;
    setRemoteStream(remote);
    setCallStatus('connecting');

    pc.onicecandidate = (event) => {
      if (!event.candidate || !inCallRef.current) return;
      const c = event.candidate.toJSON ? event.candidate.toJSON() : {
        candidate: event.candidate.candidate,
        sdpMid: event.candidate.sdpMid,
        sdpMLineIndex: event.candidate.sdpMLineIndex,
        usernameFragment: event.candidate.usernameFragment,
      };
      if (!c.candidate) return;
      emitSignal({ type: 'ice', candidate: c }, handleRateLimitedSignal);
    };

    pc.ontrack = (event) => {
      if (!inCallRef.current) return;
      const targetStream = remoteMediaStreamRef.current || new MediaStream();
      remoteMediaStreamRef.current = targetStream;
      if (event.track) {
        const alreadyPresent = targetStream
          .getTracks()
          .some((t) => t.id === event.track.id);
        if (!alreadyPresent) {
          targetStream.addTrack(event.track);
        }
        // Trigger React re-render with a fresh MediaStream wrapper containing active tracks
        setRemoteStream(new MediaStream(targetStream.getTracks()));
      }
    };

    const updateState = () => {
      if (!inCallRef.current || pcRef.current !== pc) return;
      const iceState = pc.iceConnectionState;
      const connState = pc.connectionState;
      if (iceState === 'connected' || iceState === 'completed' || connState === 'connected') {
        setCallStatus('connected');
        setCallError('');
      } else if (iceState === 'disconnected' || connState === 'disconnected') {
        setCallStatus('reconnecting');
        scheduleIceRestart(1200);
      } else if (iceState === 'failed' || connState === 'failed') {
        setCallStatus('reconnecting');
        setCallError('Direct connection interrupted — attempting to reconnect...');
        scheduleIceRestart(600);
      }
    };

    pc.oniceconnectionstatechange = updateState;
    pc.onconnectionstatechange = updateState;

    return pc;
  }, [closePeerConnection, emitSignal, handleRateLimitedSignal, scheduleIceRestart]);

  const flushQueuedIce = useCallback(async (pc) => {
    const queued = queuedIceRef.current;
    queuedIceRef.current = [];
    for (const candidate of queued) {
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale ICE candidates from superseded offers
      }
    }
  }, []);

  /**
   * Host starts WebRTC negotiation once BOTH host and guest have explicitly clicked Join.
   * Pre-allocating one audio and one video sendrecv transceiver lets either side toggle
   * mic/cam ON or OFF via replaceTrack() without renegotiation glitches.
   */
  const startHostOffer = useCallback(async () => {
    if (!inCallRef.current || roleRef.current !== 'host') return;
    const pc = createPeerConnection();
    if (!pc) return;

    const audioTr = pc.addTransceiver('audio', { direction: 'sendrecv' });
    const videoTr = pc.addTransceiver('video', { direction: 'sendrecv' });
    audioTransceiverRef.current = audioTr;
    videoTransceiverRef.current = videoTr;

    if (localAudioTrackRef.current) {
      await audioTr.sender.replaceTrack(localAudioTrackRef.current);
    }
    if (localVideoTrackRef.current) {
      await videoTr.sender.replaceTrack(localVideoTrackRef.current);
    }

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      emitSignal(
        {
          type: 'offer',
          sdp: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
        },
        handleRateLimitedSignal
      );
    } catch (err) {
      setCallError(err?.message || 'Could not start peer connection.');
    }
  }, [createPeerConnection, emitSignal, handleRateLimitedSignal]);

  const syncCallPeers = useCallback((peers) => {
    const safePeers = Array.isArray(peers) ? peers : [];
    callPeersRef.current = safePeers;
    setCallPeers(safePeers);
  }, []);

  // Explicitly join the call (mic and camera remain OFF by default until toggled)
  const joinCall = useCallback(() => {
    const activeSocket = socketRef.current;
    if (!activeSocket?.connected || !roomCodeRef.current) {
      setCallError('Wait for the study room to reconnect before joining the call.');
      return;
    }
    if (inCallRef.current) return;

    inCallRef.current = true;
    setInCall(true);
    setCallError('');
    setCallNotice('');
    setCallStatus('waiting');

    activeSocket.emit(
      'call:join',
      {
        roomCode: roomCodeRef.current,
        micOn: micOnRef.current,
        camOn: camOnRef.current,
      },
      (ack) => {
        if (!inCallRef.current) return;
        if (ack && !ack.ok) {
          endCallLocal('', { emitLeave: false });
          setCallError(ack.error || 'Could not join call.');
          return;
        }
        const peers = Array.isArray(ack?.peers) ? ack.peers : callPeersRef.current;
        syncCallPeers(peers);
        const hasPartner = peers.some((p) => p.userId !== userId);
        if (hasPartner && roleRef.current === 'host') {
          startHostOffer();
        } else if (hasPartner) {
          setCallStatus('connecting');
        } else {
          setCallStatus('waiting');
        }
      }
    );
  }, [endCallLocal, startHostOffer, syncCallPeers, userId]);

  const leaveCall = useCallback(() => {
    endCallLocal('You left the call.', { emitLeave: true });
  }, [endCallLocal]);

  const broadcastMediaState = useCallback(() => {
    if (!inCallRef.current || !socketRef.current?.connected || !roomCodeRef.current) {
      return;
    }
    socketRef.current.emit('call:media-state', {
      roomCode: roomCodeRef.current,
      micOn: micOnRef.current,
      camOn: camOnRef.current,
    });
  }, []);

  const toggleMic = useCallback(async () => {
    if (!inCallRef.current) return;
    setCallError('');

    if (micOnRef.current) {
      stopLocalTrack('audio');
      if (audioTransceiverRef.current?.sender) {
        await audioTransceiverRef.current.sender.replaceTrack(null).catch(() => {});
      }
      broadcastMediaState();
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setCallError(
        'Microphone access requires HTTPS or localhost in this browser.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      const track = stream.getAudioTracks()[0];
      if (!track) {
        throw new Error('No microphone track available.');
      }
      if (!inCallRef.current) {
        track.stop();
        return;
      }
      track.onended = () => {
        if (localAudioTrackRef.current === track) {
          stopLocalTrack('audio');
          audioTransceiverRef.current?.sender?.replaceTrack(null).catch(() => {});
          broadcastMediaState();
        }
      };
      localAudioTrackRef.current = track;
      micOnRef.current = true;
      setMicOn(true);

      if (audioTransceiverRef.current?.sender) {
        await audioTransceiverRef.current.sender.replaceTrack(track);
      }
      broadcastMediaState();
    } catch (err) {
      setCallError(describeMediaError(err, 'audio'));
    }
  }, [broadcastMediaState, stopLocalTrack]);

  const toggleCam = useCallback(async () => {
    if (!inCallRef.current) return;
    setCallError('');

    if (camOnRef.current) {
      stopLocalTrack('video');
      if (videoTransceiverRef.current?.sender) {
        await videoTransceiverRef.current.sender.replaceTrack(null).catch(() => {});
      }
      broadcastMediaState();
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      setCallError(
        'Camera access requires HTTPS or localhost in this browser.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          width: { ideal: 640, max: 1280 },
          height: { ideal: 360, max: 720 },
          frameRate: { ideal: 24, max: 30 },
        },
      });
      const track = stream.getVideoTracks()[0];
      if (!track) {
        throw new Error('No camera track available.');
      }
      if (!inCallRef.current) {
        track.stop();
        return;
      }
      track.onended = () => {
        if (localVideoTrackRef.current === track) {
          stopLocalTrack('video');
          videoTransceiverRef.current?.sender?.replaceTrack(null).catch(() => {});
          broadcastMediaState();
        }
      };
      localVideoTrackRef.current = track;
      camOnRef.current = true;
      setCamOn(true);
      setLocalVideoStream(new MediaStream([track]));

      if (videoTransceiverRef.current?.sender) {
        await videoTransceiverRef.current.sender.replaceTrack(track);
      }
      broadcastMediaState();
    } catch (err) {
      setCallError(describeMediaError(err, 'video'));
    }
  }, [broadcastMediaState, stopLocalTrack]);

  // Attach Socket.IO listeners for call presence & WebRTC signaling
  useEffect(() => {
    if (!socket) return;

    const handleCallState = ({ peers } = {}) => {
      syncCallPeers(peers);
    };

    const handlePeerJoined = ({ userId: joinedId } = {}) => {
      if (!inCallRef.current || !joinedId || joinedId === userId) return;
      setCallNotice('');
      if (roleRef.current === 'host') {
        startHostOffer();
      } else {
        setCallStatus('connecting');
      }
    };

    const handlePeerLeft = ({ userId: leftId, name } = {}) => {
      if (!leftId || leftId === userId) return;
      closePeerConnection();
      if (inCallRef.current) {
        setCallStatus('waiting');
        setCallNotice(`${name || 'Partner'} left the call.`);
      }
    };

    const handleCallEnded = ({ reason } = {}) => {
      endCallLocal(reason || 'Call ended.', {
        emitLeave: false,
        clearPeers: true,
      });
    };

    const handleWebRtcError = ({ code, retryAfterMs, message } = {}) => {
      if (!inCallRef.current) return;
      if (code === 'RATE_LIMITED') {
        handleRateLimitedSignal(retryAfterMs);
      } else if (message) {
        setCallError(message);
      }
    };

    const handleIncomingSignal = async ({ type, sdp, candidate } = {}) => {
      // Hard rule: NEVER answer, create RTCPeerConnection, or play media until
      // the local user explicitly clicked Join call.
      if (!inCallRef.current) return;

      try {
        if (type === 'offer' && sdp) {
          // Guest accepts host's initial offer or ICE-restart offer cleanly
          let pc = pcRef.current;
          if (!pc || pc.signalingState === 'closed') {
            pc = createPeerConnection();
          }
          if (!pc) return;

          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
          await flushQueuedIce(pc);

          const transceivers = pc.getTransceivers();
          const audioTr = transceivers.find(
            (t) =>
              t.receiver?.track?.kind === 'audio' ||
              t.sender?.track?.kind === 'audio'
          );
          const videoTr = transceivers.find(
            (t) =>
              t.receiver?.track?.kind === 'video' ||
              t.sender?.track?.kind === 'video'
          );
          if (audioTr) {
            audioTr.direction = 'sendrecv';
            audioTransceiverRef.current = audioTr;
            await audioTr.sender.replaceTrack(localAudioTrackRef.current || null);
          }
          if (videoTr) {
            videoTr.direction = 'sendrecv';
            videoTransceiverRef.current = videoTr;
            await videoTr.sender.replaceTrack(localVideoTrackRef.current || null);
          }

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          emitSignal(
            {
              type: 'answer',
              sdp: {
                type: pc.localDescription.type,
                sdp: pc.localDescription.sdp,
              },
            },
            handleRateLimitedSignal
          );
        } else if (type === 'answer' && sdp) {
          const pc = pcRef.current;
          if (!pc || pc.signalingState !== 'have-local-offer') return;
          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
          await flushQueuedIce(pc);
        } else if (type === 'ice' && candidate) {
          const pc = pcRef.current;
          if (!pc) return;
          if (pc.remoteDescription && pc.remoteDescription.type) {
            await pc.addIceCandidate(new RTCIceCandidate(candidate));
          } else {
            queuedIceRef.current.push(candidate);
          }
        }
      } catch (err) {
        setCallError(err?.message || 'Call connection hiccup — try rejoining.');
      }
    };

    // On Socket.IO reconnect while already in call, re-announce call membership
    // so signaling recovers seamlessly (never auto-joins if user wasn't in call).
    const handleRoomSync = (payload = {}) => {
      if (Array.isArray(payload.callPeers)) {
        syncCallPeers(payload.callPeers);
      }
      if (inCallRef.current && socket.connected && roomCodeRef.current) {
        socket.emit(
          'call:join',
          {
            roomCode: roomCodeRef.current,
            micOn: micOnRef.current,
            camOn: camOnRef.current,
          },
          (ack) => {
            if (!inCallRef.current || !ack?.ok) return;
            const peers = Array.isArray(ack.peers) ? ack.peers : [];
            syncCallPeers(peers);
            const hasPartner = peers.some((p) => p.userId !== userId);
            if (hasPartner && roleRef.current === 'host') {
              startHostOffer();
            }
          }
        );
      }
    };

    socket.on('call:state', handleCallState);
    socket.on('call:peer-joined', handlePeerJoined);
    socket.on('call:peer-left', handlePeerLeft);
    socket.on('call:ended', handleCallEnded);
    socket.on('webrtc:error', handleWebRtcError);
    socket.on('webrtc:signal', handleIncomingSignal);
    socket.on('room:sync', handleRoomSync);

    return () => {
      socket.off('call:state', handleCallState);
      socket.off('call:peer-joined', handlePeerJoined);
      socket.off('call:peer-left', handlePeerLeft);
      socket.off('call:ended', handleCallEnded);
      socket.off('webrtc:error', handleWebRtcError);
      socket.off('webrtc:signal', handleIncomingSignal);
      socket.off('room:sync', handleRoomSync);
    };
  }, [
    closePeerConnection,
    createPeerConnection,
    emitSignal,
    endCallLocal,
    flushQueuedIce,
    handleRateLimitedSignal,
    socket,
    startHostOffer,
    syncCallPeers,
    userId,
  ]);

  // Stop camera, microphone, and RTCPeerConnection on page close or unmount
  useEffect(() => {
    const handlePageHide = () => {
      endCallLocal('', { emitLeave: true });
    };
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handlePageHide);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);
      endCallLocal('', { emitLeave: true });
    };
  }, [endCallLocal]);

  return {
    inCall,
    micOn,
    camOn,
    callPeers,
    partnerPeer,
    callStatus,
    callError,
    callNotice,
    localVideoStream,
    remoteStream,
    joinCall,
    leaveCall,
    toggleMic,
    toggleCam,
    endCallLocal,
    clearCallError: () => setCallError(''),
    clearCallNotice: () => setCallNotice(''),
  };
}
