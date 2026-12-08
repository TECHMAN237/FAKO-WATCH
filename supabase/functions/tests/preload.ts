// Bun test preload: the Edge Functions import zod as "npm:zod@4.6.7" (Deno). Bun does not understand npm:
// specifiers, so the same module is registered under that name from the copy installed in this folder.
import { mock } from 'bun:test';
import * as zod from 'zod';

mock.module('npm:zod@4.6.7', () => zod);
