// `npm run e2e:seed` entry point: (re)create the E2E fixtures on the local stack.
import { seed } from "./seed";

seed().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
