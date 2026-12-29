/** Runs on every page: sends the cook logs that could not be sent before. */

import { logOutbox } from './cook-log.js';

logOutbox().sendWaiting();
