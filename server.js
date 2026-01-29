const express = require("express");
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const { Server } = require("socket.io");

const app = express(); // app FIRST

// Static frontend AFTER app is created
app.use(express.static(path.join(__dirname, "public")));

// Try to use HTTPS if certs are available (needed for camera on non‑localhost)
const keyPath = path.join(__dirname, "cert", "key.pem");
const certPath = path.join(__dirname, "cert", "cert.pem");

let server;
let protocol;

if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
  const sslOptions = {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
  };

  server = https.createServer(sslOptions, app);
  protocol = "https";
  console.log("✅ HTTPS enabled – camera will work on other devices after trusting the certificate.");
} else {
  server = http.createServer(app);
  protocol = "http";
  console.log("⚠️ No SSL certs found. Falling back to HTTP – camera will only work on localhost.");
}

const io = new Server(server, {
  cors: { origin: "*" },
});

io.on("connection", (socket) => {
  console.log("User connected:", socket.id);

  // Simple 2-peer room
  const room = "room1";
  socket.join(room);

  const roomSize = io.sockets.adapter.rooms.get(room)?.size ?? 0;

  // First peer is "initiator", second peer is "polite" (helps avoid offer-collision)
  if (roomSize === 1) socket.emit("role", { initiator: true });
  if (roomSize === 2) {
    socket.emit("role", { initiator: false });
    socket.to(room).emit("peer-joined");
  }

  socket.on("signal", (data) => {
    // data: { description?: RTCSessionDescriptionInit, candidate?: RTCIceCandidateInit }
    socket.to(room).emit("signal", data);
  });

  socket.on("disconnect", () => {
    console.log("User disconnected:", socket.id);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`Server running on ${protocol}://localhost:${PORT}`);
});
