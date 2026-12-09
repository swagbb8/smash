// Kit templates: themed sets whose slots are filled automatically from the live catalogue. A slot matches a product
// when its title contains any of the slot's phrases (whole words, case-insensitive). A kit is published only when at
// least MIN_FILLED of its slots find a sellable, in-stock product with a photo, so half-empty kits never show.
//
// Foods, drinks and supplements are not used in kits: they stay held until their labels are reviewed, and the
// drinks line (SMASH Drink Lab) is deferred. Drink kits are built from the gear around a drink instead.
export interface KitSlot {
  role: string;
  phrases: string[];
  /** Words that disqualify a product for this slot (e.g. "case" for a phone charger slot). */
  exclude?: string[];
}

export interface KitTemplate {
  key: string;
  title: string;
  description: string;
  /** Storefront departments (top-level category slugs, sub-categories included) the items must come from. */
  departments: string[];
  slots: KitSlot[];
}

export const MIN_FILLED = 3;

export const KIT_TEMPLATES: KitTemplate[] = [
  {
    key: "gym-bag",
    departments: ["fitness-equipment", "outdoors", "home"],
    title: "Gym bag starter",
    description: "The basics for lifting days: something to mix your shake in, a grip for heavy pulls, and bands for warm-ups.",
    slots: [
      { role: "Shaker bottle", phrases: ["shaker bottle", "shaker cup", "protein shaker", "shaker"] },
      { role: "Lifting straps", phrases: ["lifting straps", "wrist straps", "lifting grips", "weight lifting gloves", "gym gloves"] },
      { role: "Resistance bands", phrases: ["resistance band", "resistance bands", "loop band", "pull up band"] },
      { role: "Jump rope", phrases: ["jump rope", "skipping rope"] },
      { role: "Gym bag", phrases: ["gym bag", "duffel bag", "sports bag", "drawstring bag"] },
      { role: "Towel", phrases: ["gym towel", "sports towel", "cooling towel"] },
    ],
  },
  {
    key: "drink-mixing",
    departments: ["home", "fitness-equipment", "outdoors"],
    title: "Drink mixing kit",
    description: "Gear for making your own drinks: an infuser bottle for fruit, a shaker for powders, and a tumbler that keeps it cold.",
    slots: [
      { role: "Infuser bottle", phrases: ["infuser bottle", "fruit infuser", "infuser water bottle", "tea infuser"] },
      { role: "Shaker", phrases: ["shaker bottle", "shaker cup", "electric shaker", "blender bottle"] },
      { role: "Tumbler", phrases: ["tumbler", "insulated cup", "vacuum cup", "thermos"] },
      { role: "Ice tray", phrases: ["ice cube tray", "ice tray", "ice mold", "ice ball"] },
      { role: "Straws", phrases: ["reusable straw", "straws", "metal straw"] },
      { role: "Portable blender", phrases: ["portable blender", "mini blender", "juicer cup"] },
    ],
  },
  {
    key: "room-glow-up",
    departments: ["home", "electronics"],
    title: "Room glow-up",
    description: "Turn a plain room into a vibe: colour-changing strips, a projector for the ceiling, and soft lights for the walls.",
    slots: [
      { role: "LED strip", phrases: ["led strip", "strip lights", "led light strip", "rgb strip"], exclude: ["nightstand", "cabinet", "drawer", "table", "sofa", "wardrobe", "shelf", "dresser", "floor", "car", "drl", "headlight"] },
      { role: "Projector light", phrases: ["galaxy projector", "star projector", "sunset lamp", "projector light", "aurora"] },
      { role: "Neon sign", phrases: ["neon sign", "neon light"] },
      { role: "Fairy lights", phrases: ["fairy lights", "string lights", "curtain lights"] },
      { role: "Night light", phrases: ["night light", "moon lamp", "table lamp", "desk lamp"], exclude: ["nightstand", "cabinet", "drawer", "dresser"] },
      { role: "Wall decor", phrases: ["wall art", "wall decor", "tapestry", "wall sticker"], exclude: ["floor"] },
    ],
  },
  {
    key: "gaming-setup",
    departments: ["electronics", "office"],
    title: "Gaming setup",
    description: "Level up the desk: a better grip, a bigger mouse pad, a place for your headset, and lights behind it all.",
    slots: [
      { role: "Controller", phrases: ["controller", "gamepad", "joystick"], exclude: ["remote control car"] },
      { role: "Headset", phrases: ["gaming headset", "headset", "headphones"] },
      { role: "Mouse pad", phrases: ["mouse pad", "desk mat", "mousepad"] },
      { role: "Keyboard", phrases: ["mechanical keyboard", "gaming keyboard", "keyboard"] },
      { role: "Mouse", phrases: ["gaming mouse", "wireless mouse"] },
      { role: "Headset stand", phrases: ["headset stand", "headphone stand", "controller stand", "controller holder"] },
      { role: "Desk lights", phrases: ["led strip", "light bar", "monitor light"] },
    ],
  },
  {
    key: "desk-setup",
    departments: ["office", "electronics", "home"],
    title: "Desk setup",
    description: "A tidier, comfier desk: lift the laptop, light the screen, and give every cable a home.",
    slots: [
      { role: "Laptop stand", phrases: ["laptop stand", "laptop holder", "notebook stand"] },
      { role: "Organizer", phrases: ["desk organizer", "pen holder", "desktop organizer", "desk storage"] },
      { role: "Monitor light", phrases: ["monitor light", "screen light", "desk lamp"] },
      { role: "Cable organizer", phrases: ["cable organizer", "cable management", "cable clips"] },
      { role: "Phone stand", phrases: ["phone stand", "phone holder"] },
      { role: "USB hub", phrases: ["usb hub", "docking station", "usb c hub"] },
    ],
  },
  {
    key: "car-refresh",
    departments: ["automotive"],
    title: "Car refresh",
    description: "Small upgrades that make the drive better: a mount for your phone, somewhere for the clutter, and a clean interior.",
    slots: [
      { role: "Phone mount", phrases: ["car phone holder", "car phone mount", "car mount", "phone holder for car"] },
      { role: "Organizer", phrases: ["car organizer", "trunk organizer", "seat organizer", "seat gap"] },
      { role: "Seat covers", phrases: ["seat cover", "seat covers", "seat cushion"] },
      { role: "Cleaning", phrases: ["car vacuum", "car cleaning", "cleaning gel", "car wash"] },
      { role: "Interior lights", phrases: ["car led", "interior light", "ambient light", "atmosphere light"] },
      { role: "Steering wheel cover", phrases: ["steering wheel cover"] },
    ],
  },
  {
    key: "new-puppy",
    departments: ["pet-supplies"],
    title: "New puppy kit",
    description: "Everything for the first week home: a bed, something to chew, a leash for walks, and a brush.",
    slots: [
      { role: "Bed", phrases: ["dog bed", "pet bed", "puppy bed", "pet sofa"] },
      { role: "Toy", phrases: ["dog toy", "chew toy", "squeaky toy", "rope toy", "pet toy"] },
      { role: "Leash", phrases: ["dog leash", "leash", "harness", "dog collar"] },
      { role: "Bowl", phrases: ["dog bowl", "pet bowl", "pet feeder", "water dispenser", "slow feeder"] },
      { role: "Grooming", phrases: ["pet brush", "grooming", "dog brush", "pet comb", "deshedding"], exclude: ["table"] },
      { role: "Carrier", phrases: ["pet carrier", "dog carrier", "pet backpack"] },
    ],
  },
  {
    key: "cat-comfort",
    departments: ["pet-supplies"],
    title: "Cat comfort kit",
    description: "For a happy cat: a cozy bed, a scratcher, toys to chase, and a feeder.",
    slots: [
      { role: "Bed", phrases: ["cat bed", "cat nest", "cat cave", "cat house"] },
      { role: "Scratcher", phrases: ["cat scratcher", "scratching post", "cat tree", "scratching board"] },
      { role: "Toy", phrases: ["cat toy", "teaser", "feather wand", "laser"] },
      { role: "Feeder", phrases: ["cat bowl", "pet feeder", "water fountain", "pet bowl"] },
      { role: "Litter", phrases: ["litter mat", "litter box", "litter scoop"] },
    ],
  },
  {
    key: "camping-weekend",
    departments: ["outdoors", "fitness-equipment"],
    title: "Camping weekend",
    description: "A weekend outside: shelter, light after dark, somewhere to sleep, and a hammock for the afternoon.",
    slots: [
      { role: "Tent", phrases: ["tent", "camping tent", "sun shelter"] },
      { role: "Lantern", phrases: ["camping lantern", "camping light", "lantern", "headlamp", "flashlight"] },
      { role: "Sleeping bag", phrases: ["sleeping bag", "sleeping pad", "camping mat"] },
      { role: "Hammock", phrases: ["hammock"] },
      { role: "Cookware", phrases: ["camping stove", "camping pot", "camping cookware", "portable stove"] },
      { role: "Water", phrases: ["water bottle", "water filter", "hydration bladder"] },
    ],
  },
  {
    key: "kitchen-upgrade",
    departments: ["home"],
    title: "Kitchen upgrade",
    description: "Kitchen helpers that earn their drawer space: sharp knives, a good board, and containers for leftovers.",
    slots: [
      { role: "Knives", phrases: ["knife set", "chef knife", "kitchen knife"] },
      { role: "Cutting board", phrases: ["cutting board", "chopping board"] },
      { role: "Storage", phrases: ["food storage", "storage container", "lunch box", "jar"] },
      { role: "Gadget", phrases: ["vegetable chopper", "peeler", "kitchen gadget", "garlic press", "grater"] },
      { role: "Cookware", phrases: ["frying pan", "non-stick pan", "cookware", "saucepan", "cooking pot"] },
      { role: "Spice rack", phrases: ["spice rack", "spice organizer"] },
    ],
  },
  {
    key: "phone-essentials",
    departments: ["electronics"],
    title: "Phone essentials",
    description: "Protect it, charge it, prop it up: the accessories every new phone needs.",
    slots: [
      { role: "Case", phrases: ["phone case", "iphone case", "protective case"] },
      { role: "Screen protector", phrases: ["screen protector", "tempered glass"] },
      { role: "Charger", phrases: ["fast charger", "charger", "charging cable", "wireless charger"], exclude: ["case"] },
      { role: "Power bank", phrases: ["power bank", "portable charger"] },
      { role: "Stand", phrases: ["phone stand", "phone holder", "phone grip", "ring holder"] },
      { role: "Earbuds", phrases: ["earbuds", "wireless earphones", "bluetooth earphones"] },
    ],
  },
  {
    key: "beauty-night-in",
    departments: ["beauty"],
    title: "Beauty night in",
    description: "A self-care evening: brushes, a mirror with good light, and something for your hair and nails.",
    slots: [
      { role: "Brushes", phrases: ["makeup brush", "makeup brushes", "brush set"] },
      { role: "Mirror", phrases: ["makeup mirror", "vanity mirror", "led mirror"] },
      { role: "Hair", phrases: ["hair clip", "hair clips", "scrunchie", "hair accessories", "headband"] },
      { role: "Nails", phrases: ["nail art", "nail kit", "press on nails", "nail"] },
      { role: "Organizer", phrases: ["makeup organizer", "cosmetic bag", "makeup bag"] },
      { role: "Tool", phrases: ["facial roller", "gua sha", "face massager"] },
    ],
  },
];
