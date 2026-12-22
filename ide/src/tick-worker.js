// Posts a message every `ms` milliseconds (0 stops). Off the main thread, so WebKit's timer clamping
// and a busy main thread do not delay the tick itself (see clock.js).
let id;
onmessage = (event) => {
  clearInterval(id);
  if (event.data > 0) id = setInterval(() => postMessage(0), event.data);
};
