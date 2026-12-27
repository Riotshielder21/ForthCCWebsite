import { readFileSync } from 'node:fs';
import { normalisePhoneNumber } from '../src/utils/personalDetails.js';

const rows = JSON.parse(readFileSync(0, 'utf8'));
const clean = (value) => String(value || '').replace(/[\u200b-\u200f\u202a-\u202e\u2060\ufeff\x27]/g, '').trim();
process.stdout.write(JSON.stringify(rows.map((row) => row.map((phone) => normalisePhoneNumber(clean(phone))))));