import { connect } from "node:net";
import { spawn } from "node:child_process";

const app = spawn("npm", ["start"], { stdio: "ignore" });
app.once("exit", () => process.exit(1));
app.once("error", () => process.exit(1));

// The only path out of the private network is this fixed socket. Each
// connection is consumed by one incoming TCP stream from the local proxy.
function waitForRequest() {
  const inlet = connect("/ingress.sock");
  inlet.on("error", (error) => {
    if (error.code === "ECONNREFUSED" || error.code === "ENOENT")
      process.exit(1);
    inlet.destroy();
  });
  let used = false;
  inlet.once("close", () => {
    if (!used) setTimeout(waitForRequest, 250);
  });
  inlet.once("data", (data) => {
    used = true;
    waitForRequest();
    const service = connect(3000, "127.0.0.1");
    service.on("error", () => inlet.destroy());
    inlet.once("close", () => service.destroy());
    service.once("close", () => inlet.destroy());
    service.write(data);
    inlet.pipe(service).pipe(inlet);
  });
}

for (let i = 0; i < 4; i++) waitForRequest();
