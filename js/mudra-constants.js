/**
 * ================================================================================
 * MUDRA CONSTANTS & NORMALIZATION
 * ================================================================================
 * Single Source of Truth for Mudra Names across the application.
 * Handles normalization of ML model outputs, Rule names, and UI display names.
 * ================================================================================
 */

// 1. CANONICAL LIST (The correct UI display names)
const CANONICAL_MUDRAS = [
    'Pataka', 'Tripataka', 'Ardhapataka', 'Kartarimukha', 'Mayura',
    'Ardhachandra', 'Arala', 'Shukatunda', 'Mushti', 'Shikhara',
    'Kapittha', 'Katakamukha', 'Suchi', 'Chandrakala', 'Padmakosha',
    'Sarpashirsha', 'Mrigashirsha', 'Simhamukha', 'Kangula', 'Alapadma',
    'Chatura', 'Bhramara', 'Hamsasya', 'Hamsapaksha', 'Sandamsha',
    'Mukula', 'Tamrachuda', 'Trishula'
];

// 2. NORMALIZATION MAP (Typos/Variations -> Canonical Name)
const MUDRA_NORMALIZATION_MAP = {
    // Model Output / Common Typos      -> Canonical Name
    'pathaka': 'Pataka',
    'pataka mudra': 'Pataka',

    'tripathaka': 'Tripataka',
    'tripataka mudra': 'Tripataka',

    'ardhapathaka': 'Ardhapataka',
    'ardhapataka mudra': 'Ardhapataka',

    'katrimukha': 'Kartarimukha',
    'kartarimukham': 'Kartarimukha',
    'kartari mukham mudra': 'Kartarimukha',

    'mayura mudra': 'Mayura',

    'ardhachandran': 'Ardhachandra',
    'ardhachandra mudra': 'Ardhachandra',

    'aralam': 'Arala',
    'arala mudra': 'Arala',

    'sukatunda': 'Shukatunda',
    'shukatundam': 'Shukatunda',
    'shuka tundam mudra': 'Shukatunda',

    'musthi': 'Mushti',
    'musti': 'Mushti',
    'musthi mudra': 'Mushti',

    'shikharam': 'Shikhara',
    'sikharam': 'Shikhara',
    'shikharam mudra': 'Shikhara',

    'kapith': 'Kapittha',
    'kapitta': 'Kapittha',
    'kapittha mudra': 'Kapittha',

    'katakamukha mudra': 'Katakamukha',

    'suchi mudra': 'Suchi',

    'chandrakala mudra': 'Chandrakala',

    'padmakosa': 'Padmakosha',
    'padmakosha mudra': 'Padmakosha',

    'sarpasirsha': 'Sarpashirsha',
    'sarpashirsa': 'Sarpashirsha',
    'sarpashirsha mudra': 'Sarpashirsha',

    'mrigasirsha': 'Mrigashirsha',
    'mrugashirsha': 'Mrigashirsha',
    'mrigasheersha': 'Mrigashirsha',
    'mrigasheersha mudra': 'Mrigashirsha',

    'simhamukham': 'Simhamukha',
    'simhamukha mudra': 'Simhamukha',

    'kangulam': 'Kangula',
    'kangula mudra': 'Kangula',

    'alapadmam': 'Alapadma',
    'alapadma mudra': 'Alapadma',

    'chaturam': 'Chatura',
    'chautra': 'Chatura',
    'chatura mudra': 'Chatura',

    'bramaram': 'Bhramara',
    'bharma': 'Bhramara',
    'bhramara mudra': 'Bhramara',

    'hamsasyam': 'Hamsasya',
    'hamsasya mudra': 'Hamsasya',

    'hamsapaksha': 'Hamsapaksha',
    'hamsapaksa': 'Hamsapaksha',
    'hamsapaksha mudra': 'Hamsapaksha',

    'sandamsha mudra': 'Sandamsha',

    'mukulam': 'Mukula',
    'mukula mudra': 'Mukula',

    'tamarachudam': 'Tamrachuda',
    'tamracuda': 'Tamrachuda',
    'tamrachuda mudra': 'Tamrachuda',

    'trishulam': 'Trishula',
    'trisula': 'Trishula',
    'trishula mudra': 'Trishula',

    // Shanka (Conch - double-hand but may appear)
    'shanka': 'Shanka',
    'shanka mudra': 'Shanka',

    // Anjali / Samyukta (Double Hand)
    'anjali mudra': 'Anjali',

    // New Double Hand Normalizations
    'matsya': 'Matsya',
    'naagabandha': 'Nagabandha', 'nagabandha': 'Nagabandha',
    'svastika': 'Svastika',
    'berunda': 'Bherunda', 'bherunda': 'Bherunda',
    'chakra': 'Chakra',
    'garuda': 'Garuda',
    'karkota': 'Karkata', 'karkata': 'Karkata',
    'katariswastika': 'Kartarisvastika', 'kartarisvastika': 'Kartarisvastika',
    'katva': 'Katva',
    'pasha': 'Pasha', 'pasa': 'Pasha',
    'pushpantha': 'Pushpaputa', 'pushpaputa': 'Pushpaputa', 'puspaputa': 'Pushpaputa',
    'shivalinga': 'Shivalinga', 'sivalinga': 'Shivalinga',
    'sankha': 'Shankha', 'shanka': 'Shankha', 'shankha': 'Shankha',
    'anjali': 'Anjali', 'kapota': 'Kapota', 'dola': 'Dola', 'utsanga': 'Utsanga',
    'katakavardhana': 'Katakavardhana', 'sakata': 'Sakata', 'shakata': 'Sakata',
    'kilaka': 'Kilaka', 'kurma': 'Kurma', 'varaha': 'Varaha'
};

// 3. ASSET MAP (Canonical Name -> Filename Base)
// Handles cases where asset filenames don't match canonical names
const MUDRA_ASSET_MAP = {
    'Chatura': 'Chautra',
    'Bhramara': 'Bharma',
    'Mrigashirsha': 'Mrugashirsha-Hasta',
    'Shukatunda': 'Sukatunda',
    'Mushti': 'Musti',
    'Shikhara': 'Sikharam',
    'Tamrachuda': 'Tamracuda',
    'Trishula': 'Trisula',
    'Sarpashirsha': 'Sarpashirsa',
    'Padmakosha': 'Padmakosa',
    'Hamsapaksha': 'Hamsapaksa',

    // Double Hand Asset Mappings
    'Pasha': 'Pasa',
    'Pushpaputa': 'Puspaputa',
    'Shankha': 'Sankha',
    'Shivalinga': 'Sivalinga'
};

/**
 * Normalizes a mudra name to its Canonical form.
 * @param {string} name - The input name (e.g. "Pathaka", "Musthi Mudra")
 * @returns {string} - The standardized name (e.g. "Pataka", "Mushti") or original if not found
 */
function normalizeMudraName(name) {
    if (!name) return "";

    // Strip dataset variant suffixes such as "Katakamukha_1"
    const lower = String(name).toLowerCase().trim().replace(/_\d+$/, '');

    // Check direct map
    if (MUDRA_NORMALIZATION_MAP[lower]) {
        return MUDRA_NORMALIZATION_MAP[lower];
    }

    // Common cleanup if not in map
    const clean = lower.replace(" mudra", "").replace(/\s+/g, "");

    // Check map again with cleaned name
    if (MUDRA_NORMALIZATION_MAP[clean]) {
        return MUDRA_NORMALIZATION_MAP[clean];
    }

    // Canonical names in any casing
    const canonical = CANONICAL_MUDRAS.find(m => m.toLowerCase() === clean);
    if (canonical) return canonical;

    // Return original (capitalized) if no match found
    const base = String(name).trim().replace(/_\d+$/, '');
    return base.charAt(0).toUpperCase() + base.slice(1);
}

/**
 * Gets the asset filename base for a canonical mudra name.
 * @param {string} canonicalName 
 * @returns {string} Filename base (e.g., "Chautra" for "Chatura")
 */
function getMudraAssetBase(canonicalName) {
    return MUDRA_ASSET_MAP[canonicalName] || canonicalName;
}

/**
 * Finds every mudra mentioned in a piece of text (any known spelling).
 * Used to tag quiz questions with the mudras they test.
 * @param {string} text
 * @returns {string[]} canonical names, in order of first appearance
 */
let _mudraTextPatterns = null;
function findMudrasInText(text) {
    if (!text) return [];
    if (!_mudraTextPatterns) {
        const aliasToName = new Map();
        CANONICAL_MUDRAS.forEach(n => aliasToName.set(n.toLowerCase(), n));
        Object.entries(MUDRA_NORMALIZATION_MAP).forEach(([alias, n]) => aliasToName.set(alias.replace(/ mudra$/, ''), n));
        Object.entries(MUDRA_ASSET_MAP).forEach(([n, asset]) => aliasToName.set(asset.toLowerCase(), n));
        // Longest aliases first so "Ardhapataka" wins over "Pataka"
        _mudraTextPatterns = [...aliasToName.entries()]
            .filter(([alias]) => alias.length >= 4)
            .sort((a, b) => b[0].length - a[0].length)
            .map(([alias, name]) => ({ re: new RegExp(`\\b${alias.replace(/[-]/g, '[- ]?')}\\b`, 'i'), name }));
    }
    let remaining = String(text);
    const found = [];
    for (const { re, name } of _mudraTextPatterns) {
        const m = remaining.match(re);
        if (m) {
            found.push({ name, index: m.index });
            remaining = remaining.slice(0, m.index) + ' '.repeat(m[0].length) + remaining.slice(m.index + m[0].length);
        }
    }
    return [...new Set(found.sort((a, b) => a.index - b.index).map(f => f.name))];
}

// Export (browser global + CommonJS for the Electron main process / tests)
const MudraConstantsApi = {
    CANONICAL_MUDRAS,
    MUDRA_NORMALIZATION_MAP,
    MUDRA_ASSET_MAP,
    normalizeMudraName,
    getMudraAssetBase,
    findMudrasInText
};
if (typeof window !== 'undefined') window.MudraConstants = MudraConstantsApi;
if (typeof module !== 'undefined' && module.exports) module.exports = MudraConstantsApi;
