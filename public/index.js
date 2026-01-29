const socket = io();

const localVideo = document.getElementById("localVideo");
const remoteVideo = document.getElementById("remoteVideo");
const screenVideo = document.getElementById("screenVideo");

const micBtn = document.getElementById("micBtn");
const camBtn = document.getElementById("camBtn");
const shareBtn = document.getElementById("shareBtn");
const endBtn = document.getElementById("endBtn");
const startBtn = document.getElementById("startBtn");

let localStream;
let peerConnection;

const config = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
};

// Role: first device is initiator, second is polite (prevents offer-collision)
let isInitiator = false;
let isPolite = false;

socket.on("role", ({ initiator }) => {
  isInitiator = !!initiator;
  isPolite = !isInitiator;
});

// If second device is opened via IP on HTTP, camera/mic will be blocked by browsers.
// Force user to use HTTPS in that case.
(() => {
  const isLocalhost =
    location.hostname === "localhost" ||
    location.hostname === "127.0.0.1" ||
    location.hostname === "[::1]";

  if (!window.isSecureContext && !isLocalhost) {
    startBtn.disabled = true;
    startBtn.style.opacity = "0.6";
    alert(
      "Camera on the second device will NOT work over HTTP.\n\n" +
        "Open the app using HTTPS, for example:\n" +
        `https://${location.host}\n\n` +
        "Then accept/trust the certificate and reload."
    );
  }
})();

// Start camera with error handling (helps diagnose HTTPS / permission issues)
async function startMedia() {
  if (localStream) return;

  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      video: true,
      audio: true,
    });

    localVideo.srcObject = localStream;
  } catch (err) {
    console.error("Error accessing camera/microphone:", err);
    alert(
      "Could not access camera/microphone.\n\n" +
        "- Make sure you allowed camera + mic permissions in the browser.\n" +
        "- If you are opening this page from another device or via IP (e.g. 192.168.x.x), " +
        "you MUST use HTTPS, not plain HTTP."
    );
  }
}

// --- WebRTC (Perfect Negotiation) ---
let makingOffer = false;
let ignoreOffer = false;
let isSettingRemoteAnswerPending = false;

function ensurePeer() {
  if (peerConnection) return peerConnection;

  peerConnection = new RTCPeerConnection(config);

  // Remote media
  peerConnection.ontrack = (e) => {
    remoteVideo.srcObject = e.streams[0];
    screenVideo.srcObject = e.streams[0];
  };

  // ICE -> signaling
  peerConnection.onicecandidate = (e) => {
    if (e.candidate) socket.emit("signal", { candidate: e.candidate });
  };

  // Negotiation
  peerConnection.onnegotiationneeded = async () => {
    try {
      makingOffer = true;
      await peerConnection.setLocalDescription();
      socket.emit("signal", { description: peerConnection.localDescription });
    } catch (err) {
      console.error("Negotiation error:", err);
    } finally {
      makingOffer = false;
    }
  };

  // Add local tracks (if already started)
  if (localStream) {
    localStream.getTracks().forEach((track) => {
      peerConnection.addTrack(track, localStream);
    });
  }

  return peerConnection;
}

// Start call
async function startCall() {
  await startMedia();
  ensurePeer();

  // Add tracks if peer was created before startMedia
  const senders = peerConnection.getSenders();
  localStream.getTracks().forEach((track) => {
    const already = senders.some((s) => s.track && s.track.id === track.id);
    if (!already) peerConnection.addTrack(track, localStream);
  });

  startBtn.disabled = true;
  startBtn.style.opacity = "0.6";
}

socket.on("signal", async ({ description, candidate }) => {
  try {
    if (description) {
      await startMedia();
      ensurePeer();

      const readyForOffer =
        !makingOffer &&
        (peerConnection.signalingState === "stable" || isSettingRemoteAnswerPending);
      const offerCollision = description.type === "offer" && !readyForOffer;
      ignoreOffer = !isPolite && offerCollision;
      if (ignoreOffer) return;

      isSettingRemoteAnswerPending = description.type === "answer";
      await peerConnection.setRemoteDescription(description);
      isSettingRemoteAnswerPending = false;

      if (description.type === "offer") {
        await peerConnection.setLocalDescription();
        socket.emit("signal", { description: peerConnection.localDescription });
      }
      return;
    }

    if (candidate) {
      ensurePeer();
      try {
        await peerConnection.addIceCandidate(candidate);
      } catch (err) {
        if (!ignoreOffer) throw err;
      }
    }
  } catch (err) {
    console.error("Signal handling error:", err);
  }
});

// Screen share
shareBtn.onclick = async () => {
  try {
    // Always make sure media + peer are ready.
    await startMedia();        // this will ask for camera/mic permission if not done yet
    ensurePeer();

    // Make sure local tracks are on the peer connection
    const senders = peerConnection.getSenders();
    localStream.getTracks().forEach((track) => {
      const already = senders.some((s) => s.track && s.track.id === track.id);
      if (!already) peerConnection.addTrack(track, localStream);
    });

    // getDisplayMedia also requires HTTPS (or localhost)
    const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
    const screenTrack = screenStream.getVideoTracks()[0];
    screenVideo.srcObject = screenStream;

    let sender = peerConnection
      .getSenders()
      .find((s) => s.track && s.track.kind === "video");

    // If for some reason there is still no video sender, add one using the screen track.
    if (!sender) {
      sender = peerConnection.addTrack(screenTrack, screenStream);
    } else {
      await sender.replaceTrack(screenTrack);
    }

    // Force a renegotiation so the remote peer updates to the new track
    try {
      await peerConnection.setLocalDescription();
      socket.emit("signal", { description: peerConnection.localDescription });
    } catch (negErr) {
      console.error("Renegotiation after starting screen share failed:", negErr);
    }

    screenTrack.onended = async () => {
      const camTrack = localStream.getVideoTracks()[0];
      if (camTrack) {
        await sender.replaceTrack(camTrack);

        // Renegotiate back to camera
        try {
          await peerConnection.setLocalDescription();
          socket.emit("signal", { description: peerConnection.localDescription });
        } catch (negErr) {
          console.error("Renegotiation after stopping screen share failed:", negErr);
        }
      }
    };
  } catch (err) {
    console.error("Screen share error:", err);
    alert(
      "Screen share failed.\n\n" +
        "- Make sure you allowed screen-share permission in the browser.\n" +
        "- If you are on another device via IP, use HTTPS (not HTTP).\n" +
        "- Then try again."
    );
  }
};

// Mic toggle
micBtn.onclick = () => {
  if (!localStream) return;
  const track = localStream.getAudioTracks()[0];
  track.enabled = !track.enabled;
};

// Camera toggle
camBtn.onclick = () => {
  if (!localStream) return;
  const track = localStream.getVideoTracks()[0];
  track.enabled = !track.enabled;
};

// End call
endBtn.onclick = () => location.reload();

// Start button
startBtn.onclick = startCall;
