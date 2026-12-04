// Open-Meteo's weather codes (WMO) in the page's language, with a Lucide icon for each.

import { t } from './i18n';

export interface Sky {
  text: string;
  icon: string;
}

export function sky(code: number, day: boolean): Sky {
  const pick = (text: string, sun: string, moon = sun): Sky => ({ text: text && t(text), icon: day ? sun : moon });
  if (code === 0) return pick('晴', 'sun', 'moon');
  if (code === 1) return pick('晴', 'cloud-sun', 'cloud-moon');
  if (code === 2) return pick('多云', 'cloud-sun', 'cloud-moon');
  if (code === 3) return pick('阴', 'cloud');
  if (code === 45 || code === 48) return pick('雾', 'cloud-fog');
  if (code === 51 || code === 53 || code === 55) return pick('毛毛雨', 'cloud-drizzle');
  if (code === 56 || code === 57) return pick('冻毛毛雨', 'cloud-drizzle');
  if (code === 61) return pick('小雨', 'cloud-rain');
  if (code === 63) return pick('中雨', 'cloud-rain');
  if (code === 65) return pick('大雨', 'cloud-rain');
  if (code === 66 || code === 67) return pick('冻雨', 'cloud-rain');
  if (code === 71) return pick('小雪', 'cloud-snow');
  if (code === 73) return pick('中雪', 'cloud-snow');
  if (code === 75) return pick('大雪', 'cloud-snow');
  if (code === 77) return pick('雪粒', 'cloud-snow');
  if (code === 80 || code === 81) return pick('阵雨', 'cloud-sun-rain', 'cloud-moon-rain');
  if (code === 82) return pick('暴雨', 'cloud-rain');
  if (code === 85 || code === 86) return pick('阵雪', 'cloud-snow');
  if (code === 95) return pick('雷阵雨', 'cloud-lightning');
  if (code === 96 || code === 99) return pick('冰雹', 'cloud-hail');
  return pick('', 'cloud');
}
