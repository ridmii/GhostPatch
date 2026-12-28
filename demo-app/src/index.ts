import { createApp } from "./app.js";

const port = Number(process.env.PORT ?? 3100);
const bugEnabled = process.env.DEMO_BUG !== "off";

createApp({ bugEnabled }).listen(port, () => {
  console.log(`demo-app listening on http://localhost:${port} (bug ${bugEnabled ? "ON" : "OFF"})`);
});
