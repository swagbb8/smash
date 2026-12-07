// Search terms that walk suppliers' catalogues department by department. Suppliers such as CJ only return a few
// thousand items for a blank search, so broad coverage (towards 100,000+ unique products) comes from many terms,
// each paged to the end. Foods, supplements and drinks are included: they are imported but held by the compliance
// gate until their labels are complete.
export const DISCOVERY_KEYWORDS: string[] = [
  "",
  // Clothing
  "women dress", "women top", "women jeans", "women jacket", "women sweater", "women leggings", "women pajamas", "swimsuit", "lingerie",
  "men shirt", "men t-shirt", "men jacket", "men pants", "men hoodie", "men shorts", "men suit", "kids clothes", "baby clothes", "girls dress", "boys shirt",
  "hoodie", "sweatshirt", "socks", "underwear", "sportswear", "gym clothes", "plus size",
  // Shoes, hats, accessories
  "sneakers", "running shoes", "boots", "sandals", "slippers", "high heels", "hat", "baseball cap", "beanie", "scarf", "gloves", "belt",
  "sunglasses", "handbag", "backpack", "wallet", "tote bag", "luggage",
  // Jewelry and watches
  "necklace", "earrings", "ring", "bracelet", "anklet", "watch", "smart watch", "jewelry set", "hair accessories",
  // Gaming, computers, electronics, phones
  "gaming controller", "gaming headset", "gaming mouse", "mechanical keyboard", "mouse pad", "controller grip", "switch accessories", "ps5 accessories",
  "laptop stand", "usb hub", "webcam", "monitor light", "computer accessories", "hdmi", "power bank", "charger", "bluetooth speaker", "earbuds",
  "headphones", "projector", "drone", "action camera", "tripod", "ring light", "microphone",
  "phone case", "screen protector", "phone holder", "magnetic charger", "car phone mount", "phone lens", "selfie stick",
  // Automotive
  "car accessories", "car organizer", "car seat cover", "car cleaning", "dash cam", "car vacuum", "tire inflator", "car led", "steering wheel cover", "motorcycle accessories",
  // Workout
  "resistance band", "dumbbell", "kettlebell", "yoga mat", "jump rope", "foam roller", "lifting straps", "weight belt", "knee sleeve", "shaker bottle",
  "pull up bar", "ab roller", "massage gun", "gym bag", "fitness tracker",
  // Nutrition and drinks (held for compliance review until labelled)
  "protein powder", "creatine", "pre workout", "electrolyte", "energy drink", "sports drink", "vitamins",
  // Snacks and groceries (held for compliance review until labelled)
  "snacks", "candy", "coffee", "tea",
  // Collectibles, toys, games
  "trading card sleeves", "card binder", "collectible figure", "toys", "board game", "puzzle", "building blocks", "rc car", "plush toy", "educational toy",
  "fidget toy", "dolls", "outdoor toys", "party supplies",
  // Pets
  "dog toy", "cat toy", "dog bed", "cat bed", "pet carrier", "dog leash", "dog collar", "pet grooming", "cat litter", "aquarium", "bird cage", "pet feeder",
  // Furniture, bedroom, LED, decor
  "furniture", "bed frame", "nightstand", "bookshelf", "desk chair", "bedding set", "pillow", "blanket", "curtains", "rug",
  "led strip lights", "neon sign", "night light", "galaxy projector", "fairy lights", "wall decor", "wall art", "vase", "artificial plants", "candle", "mirror",
  // Kitchen
  "kitchen gadgets", "air fryer accessories", "blender", "coffee maker", "knife set", "cookware", "bakeware", "food storage", "water bottle", "lunch box", "spice rack",
  // Tools and hardware
  "tool set", "cordless drill", "screwdriver set", "measuring tape", "work light", "tool box", "garden tools", "hose", "plumbing", "smart plug", "security camera",
  // Outdoor, camping, fishing
  "camping gear", "tent", "sleeping bag", "camping lantern", "hiking backpack", "water filter", "portable stove", "hammock", "fishing rod", "fishing reel",
  "fishing lure", "fishing tackle box", "bike accessories", "outdoor furniture", "bbq tools",
  // Beauty and personal care
  "makeup", "lipstick", "eyeshadow", "makeup brushes", "skincare", "face mask", "hair dryer", "hair straightener", "nail art", "perfume", "shaver", "beard care", "electric toothbrush",
  // Books, school, office
  "notebook", "pens", "school supplies", "pencil case", "planner", "office supplies", "desk organizer", "stapler", "label maker", "whiteboard", "backpack for school",
  // Home
  "bathroom accessories", "storage box", "laundry", "cleaning supplies", "shower head", "towel", "closet organizer", "trash can",
  // Seasonal and holiday
  "christmas decorations", "christmas tree", "halloween decorations", "halloween costume", "valentine gift", "easter decorations", "birthday decorations", "4th of july",
  // International and trending
  "japanese", "korean", "anime", "kawaii", "viral", "trending", "gift for him", "gift for her", "tiktok",
];
