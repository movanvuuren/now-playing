// Inlines bridge.ps1 into main.js. Run: node build.js
const fs = require("fs");
const script = fs.readFileSync("bridge.ps1", "utf8").replace(/\r\n/g, "\n"); // LF so builds match on any OS
let main = fs.readFileSync("main.js", "utf8");
const re = /\/\/ <bridge>[\s\S]*?\/\/ <\/bridge>/;
if (!re.test(main)) throw new Error("bridge markers not found in main.js");
main = main.replace(re, () => `// <bridge>\nconst BRIDGE_SCRIPT = ${JSON.stringify(script)};\n// </bridge>`);
fs.writeFileSync("main.js", main);
console.log("main.js updated");
