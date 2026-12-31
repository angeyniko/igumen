// src/tests/unit/sensorIconSprite.spec.js
// Каждое имя иконки из utils/sensorIcons.js (префиксы ключей и иконки значений paramLabels) есть в спрайте,
// и каждая иконка значений из образца server/paramLabels.example.json известна клиенту.

import fs from 'fs';
import path from 'path';
import { ICON_NAMES } from '@/utils/sensorIcons';

const sprite = fs.readFileSync(path.join(__dirname, '../../components/SensorIconSprite.vue'), 'utf8');
const ids = new Set([...sprite.matchAll(/id="si-([a-z0-9-]+)"/g)].map((m) => m[1]));

test('все имена иконок есть в спрайте', () => {
  expect(ICON_NAMES.filter((n) => !ids.has(n))).toEqual([]);
});

test('иконки из server/paramLabels.example.json известны клиенту', () => {
  const example = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../../server/paramLabels.example.json'), 'utf8'));
  const used = new Set();
  for (const [key, entry] of Object.entries(example)) {
    if (key.startsWith('_')) continue;
    for (const spec of Object.values(entry.icons || {})) if (spec.icon) used.add(spec.icon);
  }
  expect([...used].filter((n) => !ICON_NAMES.includes(n))).toEqual([]);
});
