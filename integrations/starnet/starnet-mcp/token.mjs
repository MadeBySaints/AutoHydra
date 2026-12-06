#!/usr/bin/env node
import { randomBytes } from 'node:crypto';

// StarNet refuses to enable /v1 unless STARNET_API_KEY is at least 16 chars.
console.log(randomBytes(32).toString('hex'));
