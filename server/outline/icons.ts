import { createRequire } from "node:module";

/** Outline draws these icons itself. Mindframe uses emoji, so each gets the closest one. */
const ICONS: Record<string, string> = {
  academicCap: "🎓", bicycle: "🚲", beaker: "🧪", buildingBlocks: "🧱", bookmark: "🔖", browser: "🌐", collection: "🗂️", coins: "🪙", camera: "📷",
  carrot: "🥕", clock: "🕒", cloud: "☁️", code: "💻", database: "🗄️", done: "✅", email: "✉️", eye: "👁️", feedback: "💬", flame: "🔥", graph: "📈",
  globe: "🌍", hashtag: "#️⃣", info: "ℹ️", icecream: "🍦", image: "🖼️", internet: "🌐", leaf: "🍃", library: "🏛️", lightbulb: "💡", lightning: "⚡",
  letter: "🔤", math: "🧮", moon: "🌙", notepad: "🗒️", padlock: "🔒", palette: "🎨", pencil: "✏️", plane: "✈️", promote: "📣", ramen: "🍜",
  question: "❓", server: "🖥️", sun: "☀️", shapes: "🔷", sport: "🏀", smiley: "🙂", target: "🎯", team: "👥", terminal: "⌨️", thumbsup: "👍",
  truck: "🚚", tools: "🛠️", vehicle: "🚗", warning: "⚠️", "bag-shopping": "🛍️", book: "📖", brush: "🖌️", "cake-candles": "🎂", cat: "🐈",
  clapperboard: "🎬", "compact-disc": "💿", "cookie-bite": "🍪", crow: "🐦", crown: "👑", cube: "🧊", dna: "🧬", dog: "🐕", "dollar-sign": "💲",
  display: "🖥️", droplet: "💧", "face-dizzy": "😵", "face-grin-stars": "🤩", "face-laugh": "😄", "face-meh": "😐", "face-smile-beam": "😊",
  "face-smile-wink": "😉", "face-surprise": "😮", feather: "🪶", fish: "🐟", "folder-closed": "📁", "flask-vial": "⚗️", gamepad: "🎮", gauge: "⏱️",
  gem: "💎", gift: "🎁", hammer: "🔨", "hands-clapping": "👏", heart: "❤️", industry: "🏭", "kit-medical": "⛑️", laptop: "💻", "laptop-code": "💻",
  magnet: "🧲", map: "🗺️", microchip: "🔌", "mountain-sun": "🏔️", "mug-hot": "☕", "network-wired": "🔗", newspaper: "📰", "paint-roller": "🎨",
  passport: "🛂", paw: "🐾", "pen-ruler": "📐", "peso-sign": "💱", "phone-volume": "📞", "pizza-slice": "🍕", prescription: "💊", "puzzle-piece": "🧩",
  rainbow: "🌈", "record-vinyl": "🎵", road: "🛣️", robot: "🤖", rocket: "🚀", sailboat: "⛵", scissors: "✂️", seedling: "🌱", shield: "🛡️", shirt: "👕",
  shop: "🏪", snowflake: "❄️", socks: "🧦", "solar-panel": "🔋", spa: "🪷", "star-and-crescent": "☪️", "star-of-life": "⚕️", "sterling-sign": "💷",
  swatchbook: "🎨", tent: "⛺", tooth: "🦷", "tower-cell": "📡", tractor: "🚜", train: "🚆", tree: "🌳", trophy: "🏆", umbrella: "☂️",
  "umbrella-beach": "🏖️", "universal-access": "♿", "user-graduate": "🧑‍🎓", utensils: "🍴", vault: "🔐", "wand-sparkles": "🪄", "web-awesome": "👑",
  "wheelchair-move": "🧑‍🦽", worm: "🪱", "yen-sign": "💴", apple: "🍎", windows: "🪟", android: "🤖", python: "🐍", "x-twitter": "🐦", bluesky: "🦋",
  github: "🐙", gitlab: "🦊", discord: "🎮", docker: "🐳", codepen: "🖊️", dropbox: "📦", paypal: "💳", shopify: "🛒", swift: "🐦", slack: "💬",
  circle: "⚪", square: "⬜", pentagon: "🔷", hexagon: "🔷", diamond: "🔶", spiral: "🌀", "square-js": "🟨",
};

export function pageIcon(icon: string | null | undefined): string | null {
  if (!icon) return null;
  if (ICONS[icon]) return ICONS[icon];
  // Anything else spelled in letters is an icon we do not know, or the id of an uploaded emoji.
  return /[a-z]/i.test(icon) || icon.length > 30 ? null : icon;
}

let byName: Map<string, string> | undefined;

/** The character for a name such as "thumbs_up". Undefined for emoji that a workspace uploaded itself. */
export function emojiNamed(name: string): string | undefined {
  if (!byName) {
    const data = createRequire(import.meta.url)("@emoji-mart/data") as { emojis: Record<string, { skins: { native: string }[] }> };
    byName = new Map(Object.entries(data.emojis).map(([id, emoji]) => [id.replace(/-/g, "_"), emoji.skins[0]!.native]));
    byName.set("thumbs_up", "👍").set("thumbs_down", "👎");
  }
  return byName.get(name.replace(/:/g, "").replace(/(?<=\w)-(?=\w)/g, "_"));
}
