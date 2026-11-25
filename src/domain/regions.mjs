export const REGIONS = [
  { code: 'HK', flag: '🇭🇰', name: '香港', pattern: /🇭🇰|香港|hong[ -]?kong|\bHK\b/i },
  { code: 'TW', flag: '🇹🇼', name: '台湾', pattern: /🇹🇼|台湾|台灣|taiwan|\bTW\b/i },
  { code: 'JP', flag: '🇯🇵', name: '日本', pattern: /🇯🇵|日本|东京|東京|大阪|japan|tokyo|\bJP\b/i },
  { code: 'SG', flag: '🇸🇬', name: '新加坡', pattern: /🇸🇬|新加坡|狮城|singapore|\bSG\b/i },
  { code: 'US', flag: '🇺🇸', name: '美国', pattern: /🇺🇸|美国|美國|united states|\bUSA?\b/i },
  { code: 'KR', flag: '🇰🇷', name: '韩国', pattern: /🇰🇷|韩国|韓國|首尔|korea|\bKR\b/i },
  { code: 'GB', flag: '🇬🇧', name: '英国', pattern: /🇬🇧|英国|英國|伦敦|london|\b(UK|GB)\b/i },
  { code: 'DE', flag: '🇩🇪', name: '德国', pattern: /🇩🇪|德国|德國|germany|frankfurt|\bDE\b/i },
  { code: 'CA', flag: '🇨🇦', name: '加拿大', pattern: /🇨🇦|加拿大|canada|\bCA\b/i },
  { code: 'AU', flag: '🇦🇺', name: '澳大利亚', pattern: /🇦🇺|澳大利亚|澳洲|australia|\bAU\b/i },
  { code: 'CN', flag: '🇨🇳', name: '中国大陆', pattern: /🇨🇳|大陆|中國|中国|\bCN\b/i },
];

export function regionOf(name) {
  return REGIONS.find(({ pattern }) => pattern.test(name.replaceAll('_', ' ')));
}
