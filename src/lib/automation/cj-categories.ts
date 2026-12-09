// CJ Dropshipping leaf categories (from GET /product/getCategory, 2026-12-09), walked one page at a time by the nightly
// import so the whole catalogue is covered. Left out on purpose: Pet Snacks (food), Kitchen Knives, Adult Wellness,
// Health Care Products. Every imported item still goes through the compliance gate.
export const CJ_CATEGORY_KEYWORDS: string[] = [
  "category:0DC4DF6F-4EC5-47DF-B20D-863ADF69319F", // Women's Clothing > Accessories > Scarves & Wraps
  "category:1374953557614268416", // Women's Clothing > Accessories > Face Masks
  "category:1E4A1FD7-738C-4AEF-9793-BDE062158BD6", // Women's Clothing > Accessories > Belts & Cummerbunds
  "category:2EB0613C-E73D-4A09-A21C-90E5F1C227D3", // Women's Clothing > Accessories > Woman Prescription Glasses
  "category:3B4C41C0-EA46-4F03-A2F4-9A9948947439", // Women's Clothing > Accessories > Eyewear & Accessories
  "category:7B2039D9-FF87-4514-954B-021289724271", // Women's Clothing > Accessories > Woman Gloves & Mittens
  "category:96EBD53A-C941-445C-BBBD-C1D9F858E433", // Women's Clothing > Accessories > Woman Socks
  "category:F72DD534-E394-4958-B591-149C488648D7", // Women's Clothing > Accessories > Woman Hats & Caps
  "category:2502190916161603800", // Women's Clothing > Couple&Parent-Child Clothing > Couple&Parent-Child Sweatshirts
  "category:2502190916291603600", // Women's Clothing > Couple&Parent-Child Clothing > Couple&Parent-Child Short-Sleeves
  "category:2502190916401605200", // Women's Clothing > Couple&Parent-Child Clothing > Couple&Parent -Child Jackets
  "category:2502190916551623100", // Women's Clothing > Couple&Parent-Child Clothing > Couple&Parent-Child Tops
  "category:2502190917131623500", // Women's Clothing > Couple&Parent-Child Clothing > Couple&Parent-Child Suits
  "category:2502190917241609600", // Women's Clothing > Couple&Parent-Child Clothing > Couple&Parent-Child Pants
  "category:2608160527241639100", // Women's Clothing > Women's Jackets > Women's Casual Jackets
  "category:2608160527511604800", // Women's Clothing > Women's Jackets > Women's Baseball Jackets
  "category:2608160529211619800", // Women's Clothing > Women's Sweatshirts & Hoodies > Women's Sweatpants
  "category:2608160529341639700", // Women's Clothing > Women's Sweatshirts & Hoodies > Women's Sweatsuit Sets
  "category:2608160529501617800", // Women's Clothing > Women's Sweatshirts & Hoodies > Women's Sweatshirt Dresses
  "category:2608160530111633000", // Women's Clothing > Women's Sweatshirts & Hoodies > Women's Zip-Up Hoodies
  "category:2608160530581610700", // Women's Clothing > Women's Sweaters > Women's Cardigans
  "category:2608160531131634500", // Women's Clothing > Women's Sweaters > Women's Knit Sets
  "category:2608160531301606200", // Women's Clothing > Women's Sweaters > Women's Knit Skirts
  "category:2608160531441609600", // Women's Clothing > Women's Sweaters > Women's Knit Bottoms
  "category:2608160531571608800", // Women's Clothing > Women's Sweaters > Women's Sweater Dresses
  "category:2608160532421634700", // Women's Clothing > Women's Denim > Women's Denim Tops
  "category:2608160532561632500", // Women's Clothing > Women's Denim > Women's Denim Jackets
  "category:2608160533091607400", // Women's Clothing > Women's Denim > Women's Denim Sets
  "category:2608160533221605900", // Women's Clothing > Women's Denim > Women's Denim Skirts
  "category:2608160533351632400", // Women's Clothing > Women's Denim > Women's Denim Dresses
  "category:1357251872037146624", // Women's Clothing > Tops & Sets > Ladies Short Sleeve
  "category:2409230541301627300", // Women's Clothing > Tops & Sets > Women's Camis
  "category:2502140253001614100", // Women's Clothing > Tops & Sets > Women's Vests
  "category:2502190153271613100", // Women's Clothing > Tops & Sets > Women's Short-Sleeved Shirts
  "category:2502190153531612600", // Women's Clothing > Tops & Sets > Women's Long-Sleeved Shirts
  "category:2608160537391613300", // Women's Clothing > Tops & Sets > Women's Suit Sets
  "category:2608160537581622600", // Women's Clothing > Tops & Sets > Women's Activewear Sets
  "category:2608160538131610000", // Women's Clothing > Tops & Sets > Women's Casual Sets
  "category:2608160538271616900", // Women's Clothing > Tops & Sets > Women's Three-Piece Sets
  "category:2608160545291607100", // Women's Clothing > Tops & Sets > Women's Tube Tops
  "category:2608160545471613800", // Women's Clothing > Tops & Sets > Women's Sleeveless Tops
  "category:5A3E7341-18B5-4C61-BFCD-8965B3479A9A", // Women's Clothing > Tops & Sets > Blouses & Shirts
  "category:5E656DFB-9BAE-44DD-A755-40AFA2E0E686", // Women's Clothing > Tops & Sets > Woman Hoodies & Sweatshirts
  "category:7B69E34F-43A3-4143-A22D-30786EE97998", // Women's Clothing > Tops & Sets > Jumpsuits
  "category:7D611AF5-5135-4BBB-86F6-E80179F8E5B8", // Women's Clothing > Tops & Sets > Rompers
  "category:D2432903-0D4E-4787-886F-D3D9DA7890D9", // Women's Clothing > Tops & Sets > Lady Dresses
  "category:DE9C662C-3F48-4855-87E7-E18733EFF6D2", // Women's Clothing > Tops & Sets > Sweaters
  "category:ECDBD4C4-7467-4831-9F55-740E3C7968BE", // Women's Clothing > Tops & Sets > Suits & Sets
  "category:2608160534451626700", // Women's Clothing > Bottoms > Women's Skirts
  "category:2608160535351630600", // Women's Clothing > Bottoms > Women's Overalls
  "category:2608160535491639000", // Women's Clothing > Bottoms > Women's Flare Pants
  "category:2608160536061621100", // Women's Clothing > Bottoms > Women's Straight-Leg Pants
  "category:2608160536221621800", // Women's Clothing > Bottoms > Women's Suit Pants
  "category:2608160536541612900", // Women's Clothing > Bottoms > Women's Cargo Pants
  "category:396E962A-5632-49C2-B9BF-9529DE3B9141", // Women's Clothing > Bottoms > Leggings
  "category:3B8946E7-B608-4DAB-B2F0-C425B7875035", // Women's Clothing > Bottoms > Skirts
  "category:63584B9B-5275-4268-8BEA-7D3C7A7BB925", // Women's Clothing > Bottoms > Woman Jeans
  "category:8A22518D-0C6F-430D-8CD9-7E043062A279", // Women's Clothing > Bottoms > Woman Shorts
  "category:9694B484-7EA0-4D71-993B-9CF02D24B271", // Women's Clothing > Bottoms > Pants & Capris
  "category:A7DE167B-ECFF-481E-A52A-2E7937BFAA95", // Women's Clothing > Bottoms > Wide Leg Pants
  "category:07398ADB-FC5E-4CC4-AD00-EB230E779E88", // Women's Clothing > Outerwear & Jackets > Blazers
  "category:1366AF62-E9CB-4834-9EC9-6126C077B5E0", // Women's Clothing > Outerwear & Jackets > Wool & Blend
  "category:2409230541081607100", // Women's Clothing > Outerwear & Jackets > Women's Padded Jackets
  "category:2608160539111638000", // Women's Clothing > Outerwear & Jackets > Women's Coats
  "category:2608160539271629300", // Women's Clothing > Outerwear & Jackets > Women's Sherpa Jackets
  "category:2608160539511627300", // Women's Clothing > Outerwear & Jackets > Women's Fur Coats
  "category:2608160540161631000", // Women's Clothing > Outerwear & Jackets > Women's Fur-Paneled Jackets
  "category:2608160540331612200", // Women's Clothing > Outerwear & Jackets > Women's Wool Coats
  "category:2608160540541611800", // Women's Clothing > Outerwear & Jackets > Women's Outerwear
  "category:2608160541101612400", // Women's Clothing > Outerwear & Jackets > Women's Shell Jackets
  "category:2608160541241617200", // Women's Clothing > Outerwear & Jackets > Women's Blazers
  "category:2608160541391606000", // Women's Clothing > Outerwear & Jackets > Women's Capes
  "category:441DA450-5E5F-41DF-8911-3BAE883C30E8", // Women's Clothing > Outerwear & Jackets > Woman Trench
  "category:4CF7E664-A644-4B96-951B-B76FA973320A", // Women's Clothing > Outerwear & Jackets > Basic Jacket
  "category:D680731F-1AE8-46E4-9BE7-E98C39F07E1E", // Women's Clothing > Outerwear & Jackets > Leather & Suede
  "category:F5C6B4C3-0362-40D3-811B-19C37C5C4AC2", // Women's Clothing > Outerwear & Jackets > Real Fur
  "category:1AFD1C87-0BB1-4BAB-AA1A-D082E767811C", // Women's Clothing > Weddings & Events > Cocktail Dresses
  "category:30E8E5CF-FBBA-48DA-84DD-E29D733089E0", // Women's Clothing > Weddings & Events > Evening Dresses
  "category:6C2516C4-F999-434C-B3F4-467FAFA13E2E", // Women's Clothing > Weddings & Events > Bridesmaid Dresses
  "category:88E43313-84C6-4550-B2C7-83A415AFA2DD", // Women's Clothing > Weddings & Events > Prom Dresses
  "category:935BCF1B-5D61-422F-8439-19179FE8B492", // Women's Clothing > Weddings & Events > Wedding Dresses
  "category:95C53342-6277-4FEC-B450-6D3F9EEDD6A1", // Women's Clothing > Weddings & Events > Flower Girl Dresses
  "category:2410110340031614900", // Pet Supplies > Pet Toys > Pet Training and Educational Toys
  "category:2410110340161623400", // Pet Supplies > Pet Toys > Pet Sound Toys
  "category:2410110340291603400", // Pet Supplies > Pet Toys > Pet Tunnel Toys
  "category:2410110342021620700", // Pet Supplies > Pet Outdoor Supplies > Barking Control Equipments
  "category:2410110342161616300", // Pet Supplies > Pet Outdoor Supplies > Trainers
  "category:2410110342321607200", // Pet Supplies > Pet Outdoor Supplies > Dog Training Pads & Diapers
  "category:2410110342571606700", // Pet Supplies > Pet Outdoor Supplies > Pet Bags
  "category:2410110343091603200", // Pet Supplies > Pet Outdoor Supplies > Pet Seat Belts
  "category:2410110343211625200", // Pet Supplies > Pet Outdoor Supplies > Pet Car Mats
  "category:2410110343361612300", // Pet Supplies > Pet Outdoor Supplies > Pet Guardrails
  "category:2410110343481625100", // Pet Supplies > Bird Supplies > Bird Feeders
  "category:2410110344031621500", // Pet Supplies > Bird Supplies > Bird Cages
  "category:2410110344161629700", // Pet Supplies > Bird Supplies > Bird Swings
  "category:2410110344291609800", // Pet Supplies > Bird Supplies > Bird Toys
  "category:2410110344421608600", // Pet Supplies > Bird Supplies > Bird Travel Bags
  "category:2410110344551611100", // Pet Supplies > Bird Supplies > Bird Accessories
  "category:2410110345121610800", // Pet Supplies > Fish & Aquatic Pets > Fish Tanks
  "category:2410110345231624700", // Pet Supplies > Fish & Aquatic Pets > Fish Tank Decorations
  "category:2410110347591607300", // Pet Supplies > Fish & Aquatic Pets > Fish Tank Cleaning Supplies
  "category:2410110348131619300", // Pet Supplies > Pet Apparels > Pet Dresses
  "category:2410110348271614500", // Pet Supplies > Pet Apparels > Pet Tops
  "category:2410110348401611500", // Pet Supplies > Pet Apparels > Pet Sweaters
  "category:2410110348531624100", // Pet Supplies > Pet Apparels > Pet Sweatshirts & Hoodies
  "category:2410110349061619800", // Pet Supplies > Pet Apparels > Pet Coats & Jackets
  "category:2410110349201623700", // Pet Supplies > Pet Apparels > Pet Jumpsuits
  "category:2410110349341618600", // Pet Supplies > Pet Apparels > Pet Pajamas
  "category:2410110349471606300", // Pet Supplies > Pet Apparels > Pet Clothings
  "category:2410110350021615300", // Pet Supplies > Pet Apparels > Pet Functional Clothings
  "category:2410110350161600700", // Pet Supplies > Pet Apparels > Pet Clothing Sets
  "category:2410110350311612500", // Pet Supplies > Pet Apparels > Pet Down & Parkas
  "category:2410110350451606900", // Pet Supplies > Pet Apparels > Pet Shoes & Socks
  "category:2410110350591620800", // Pet Supplies > Pet Apparels > Pet Scarves
  "category:2410110351121613900", // Pet Supplies > Pet Apparels > Pet Bags
  "category:2410110351231616600", // Pet Supplies > Pet Collars, Harnesses & Accessories > Pet Hair Accessories
  "category:2410110351401621300", // Pet Supplies > Pet Collars, Harnesses & Accessories > Pet Bows & Ties
  "category:2410110351521627800", // Pet Supplies > Pet Collars, Harnesses & Accessories > Pet Necklaces
  "category:2410110352051607900", // Pet Supplies > Pet Collars, Harnesses & Accessories > Pet Headwears
  "category:2410110352191611200", // Pet Supplies > Pet Collars, Harnesses & Accessories > Pet Glasses
  "category:2410110352331629800", // Pet Supplies > Pet Collars, Harnesses & Accessories > Pet Collars
  "category:2410110353131601000", // Pet Supplies > Pet Collars, Harnesses & Accessories > Pet Muzzles
  "category:2410110354301620700", // Pet Supplies > Pet Collars, Harnesses & Accessories > Custom Pet tags, Collars, Leashes & Harnesses
  "category:2410110355021623200", // Pet Supplies > Pet Groomings > Pet Nail Polishers
  "category:2410110355151622300", // Pet Supplies > Pet Groomings > Pet Shower Products
  "category:2410110355321622400", // Pet Supplies > Pet Groomings > Pet Towels
  "category:2410110356041603300", // Pet Supplies > Pet Furnitures > Pet Furniture Protectors
  "category:2410110356301618100", // Pet Supplies > Pet Furnitures > Pet Furniture Tools
  "category:2410110356441603600", // Pet Supplies > Pet Furnitures > Pet Houses & Cages
  "category:2410110356561607500", // Pet Supplies > Pet Furnitures > Dog Stairs & Steps
  "category:2410110357091627600", // Pet Supplies > Pet Furnitures > Pet Tents
  "category:2410110357221629500", // Pet Supplies > Pet Furnitures > Pet Hammocks
  "category:2410110357391611900", // Pet Supplies > Pet Bedding > Pet Mats
  "category:2410110358191601900", // Pet Supplies > Pet Bedding > Pet Blankets & Quilts
  "category:1A9A9965-A914-46D7-B8E2-49AD256F2B6B", // Home, Garden & Furniture > Home Textiles > Curtains
  "category:2601070550351602500", // Home, Garden & Furniture > Home Textiles > Floor Mats
  "category:300CC260-CF9D-4AEA-9FC2-6C8DB8A35B51", // Home, Garden & Furniture > Home Textiles > Cushion Covers
  "category:331F43CE-CA1D-45F2-BE2A-8AE62EC10251", // Home, Garden & Furniture > Home Textiles > Towels
  "category:36F37524-3EAF-4E20-B989-10137FD0ED70", // Home, Garden & Furniture > Home Textiles > Comforters
  "category:496E6FFC-4BC4-4CA6-8225-5BC0D56E8E11", // Home, Garden & Furniture > Home Textiles > Bedding Sets
  "category:6939DA08-F7F8-48FB-A7E8-169AEAC92404", // Home, Garden & Furniture > Home Textiles > Pillows
  "category:664B9B04-4697-437A-AA46-631EFCC3DF03", // Home, Garden & Furniture > Arts, Crafts & Sewing > Lace
  "category:93671B1A-DE8F-4398-B139-8B2214206648", // Home, Garden & Furniture > Arts, Crafts & Sewing > Apparel Sewing & Fabric
  "category:C8AA2A38-B339-468F-87D3-AD2DB0697F93", // Home, Garden & Furniture > Arts, Crafts & Sewing > Cross-Stitch
  "category:D60B979B-3779-47BD-8F55-D17581817273", // Home, Garden & Furniture > Arts, Crafts & Sewing > Ribbons
  "category:EEC881A3-0A55-4BBF-9ADB-EB290116A67A", // Home, Garden & Furniture > Arts, Crafts & Sewing > Diamond Painting Cross Stitch
  "category:FD2629CD-9379-4EC4-BCF3-5998AEA3E642", // Home, Garden & Furniture > Arts, Crafts & Sewing > Fabric
  "category:2502140306571605000", // Home, Garden & Furniture > Musical Instruments > Guitars
  "category:2502140307181607100", // Home, Garden & Furniture > Musical Instruments > Violins
  "category:2603180848241600400", // Home, Garden & Furniture > Musical Instruments > Steel Tongue Drum
  "category:768DE38B-3FCB-4DD1-B14C-687F03F78D0A", // Home, Garden & Furniture > Festive & Party Supplies > Invitation Cards
  "category:779524FE-7E6E-4948-A739-999E07602BE5", // Home, Garden & Furniture > Festive & Party Supplies > Cake Decorating Supplies
  "category:7B975B46-46DF-4C3A-BC58-1F4F2DDB9413", // Home, Garden & Furniture > Festive & Party Supplies > Decorative Flowers & Wreaths
  "category:9F52617D-F420-4FA7-8F25-53A9577A9111", // Home, Garden & Furniture > Festive & Party Supplies > Party Masks
  "category:C329460A-9074-4E42-B1FD-D9E91568A64B", // Home, Garden & Furniture > Festive & Party Supplies > Event & Party Supplies
  "category:0F4CFA22-8B97-4016-94A6-18066B9BD05C", // Home, Garden & Furniture > Kitchen, Dining & Bar > Dinnerware
  "category:1711658677159079936", // Home, Garden & Furniture > Home Storage > Seasonal products
  "category:2409230543341601500", // Home, Garden & Furniture > Home Storage > Stationeries
  "category:2410301014451618100", // Home, Garden & Furniture > Home Storage > Furniture
  "category:2502140315331600200", // Home, Garden & Furniture > Home Storage > Storage Bags & Cases & Boxes
  "category:2601070551041636400", // Home, Garden & Furniture > Home Storage > First Aid Supplies
  "category:A0E89009-FFD6-4B2E-906A-8076DF45B32C", // Home, Garden & Furniture > Home Storage > Clothing & Wardrobe Storage
  "category:B62EE40F-7650-4715-A7A5-BA227540593C", // Home, Garden & Furniture > Home Storage > Bathroom Storage
  "category:1B1A9B82-1833-4721-88CA-86F5F542D7A5", // Health, Beauty & Hair > Nail Art & Tools > Nail Glitters
  "category:25A6516D-3AE3-4207-BA00-6FD3CCE20201", // Health, Beauty & Hair > Nail Art & Tools > Stickers & Decals
  "category:26F7660F-A00A-468A-BA29-E61A465C0D0B", // Health, Beauty & Hair > Nail Art & Tools > Nail Decorations
  "category:9F96CE84-962D-4992-81DC-BF79A4A9002D", // Health, Beauty & Hair > Nail Art & Tools > Nail Gel
  "category:E157D35B-156B-49F6-A678-7C55D4E81D6C", // Health, Beauty & Hair > Nail Art & Tools > Nail Dryers
  "category:B3D7C9CA-9B1E-4E97-8310-39083F0308C9", // Health, Beauty & Hair > Hair & Accessories > Human Hair
  "category:C8148B69-25D4-4DEE-8388-3D627D35163D", // Health, Beauty & Hair > Synthetic Hair > Cosplay Wigs
  "category:5DE3BC4F-41A8-4806-8E66-47537903123A", // Health, Beauty & Hair > Skin Care > Razor
  "category:88AF62DE-5586-40E4-A287-864523D9AE50", // Health, Beauty & Hair > Skin Care > Face Masks
  "category:B6A8B971-793B-4F9E-AA56-3A5D12F63827", // Health, Beauty & Hair > Skin Care > Sun Care
  "category:CB1A9CEF-8333-4D2F-B19A-418C6DE376C7", // Health, Beauty & Hair > Skin Care > Essential Oil
  "category:E0238E88-0C63-427F-812E-BA1FCE4C67B4", // Health, Beauty & Hair > Skin Care > Body Care
  "category:EDE3FAD9-0E6C-4F7C-9016-A2299469AA7C", // Health, Beauty & Hair > Skin Care > Facial Care
  "category:4B3ED595-B44D-4A7A-81F8-B0E3B272B62A", // Health, Beauty & Hair > Hair Weaves > Pre-Colored One Pack
  "category:57DCC498-DF74-4E8F-929F-F4DF256AA72D", // Health, Beauty & Hair > Hair Weaves > Hair Weaving
  "category:9A3105F2-AFFD-42FC-8A52-D0FB4ACDCB63", // Health, Beauty & Hair > Hair Weaves > Hair Styling
  "category:C6368BAF-38E8-4741-86F3-66878F069841", // Health, Beauty & Hair > Hair Weaves > Salon Bundle Hair
  "category:D7EF49F5-F75D-45DC-A0BB-CFCFF4346E18", // Health, Beauty & Hair > Hair Weaves > Pre-Colored Hair Weave
  "category:2502140902411611700", // Health, Beauty & Hair > Makeup > Eyebrow Pencil
  "category:426792A7-4906-403D-AD17-8293AFF00E66", // Health, Beauty & Hair > Makeup > Makeup Set
  "category:8FB2C16C-4C1B-4B5A-89F8-BC30FB2C442A", // Health, Beauty & Hair > Makeup > Eyeshadow
  "category:B68DF53F-4DD5-4659-A530-66D414CF2147", // Health, Beauty & Hair > Makeup > Lipstick
  "category:E31E5996-7B86-4FEC-B929-9AEB11E76853", // Health, Beauty & Hair > Makeup > False Eyelashes
  "category:44733589-BEE4-448D-86F9-A1B5A9710C79", // Health, Beauty & Hair > Wigs & Extensions > Human Hair Wigs
  "category:6ADDD8E4-4141-4B5A-9A85-6D87FED7799C", // Health, Beauty & Hair > Wigs & Extensions > Synthetic Hair Pieces
  "category:6C4CEB64-10FD-447E-BB1D-F6F5C1E71442", // Health, Beauty & Hair > Wigs & Extensions > Synthetic Lace Wigs
  "category:93B5702F-DEF0-443D-847B-9287DEDF5BD9", // Health, Beauty & Hair > Wigs & Extensions > Human Hair Lace Wigs
  "category:B30591BD-0353-4791-8BF6-F4876CC7F9B1", // Health, Beauty & Hair > Wigs & Extensions > Hair Braids
  "category:DB81767B-2083-4C66-8E8D-1A0D897ABA7C", // Health, Beauty & Hair > Wigs & Extensions > Synthetic Wigs
  "category:47D355FB-E6C1-4E0B-AE31-0B1696A4B68E", // Health, Beauty & Hair > Beauty Tools > Straightening Irons
  "category:6D086E0D-8C3F-4B99-BA44-140F3F7C444E", // Health, Beauty & Hair > Beauty Tools > Electric Face Cleanser
  "category:C75F27EE-695C-423E-BCB4-7CFE67221332", // Health, Beauty & Hair > Beauty Tools > Curling Iron
  "category:D23FFB85-4185-4FA3-BAF0-224A4F516741", // Health, Beauty & Hair > Beauty Tools > Facial Steamer
  "category:04B879BE-79E7-4CB9-B493-B03F628B5130", // Jewelry & Watches > Wedding & Engagement > Bridal Jewelry Sets
  "category:443467E0-29C5-4850-9BF4-B0D8F9008EEB", // Jewelry & Watches > Wedding & Engagement > Wedding Hair Jewelry
  "category:FCE034F6-A2BF-47E3-852F-FA9F67F904B2", // Jewelry & Watches > Wedding & Engagement > Engagement Rings
  "category:FCF87613-7AF4-4053-B688-B415FDD242CE", // Jewelry & Watches > Wedding & Engagement > Wedding & Engagement
  "category:0615F8DB-C10F-4BEF-892B-1C5B04268938", // Jewelry & Watches > Fashion Jewelry > Bracelets & Bangles
  "category:1363024200339689472", // Jewelry & Watches > Fashion Jewelry > Brooches
  "category:1363289906151034880", // Jewelry & Watches > Fashion Jewelry > Keychains
  "category:2601070547231620800", // Jewelry & Watches > Fashion Jewelry > Pocket Watches
  "category:2601070548141611900", // Jewelry & Watches > Fashion Jewelry > Anklets
  "category:2909669F-96C4-457A-A425-19799F2A47BF", // Jewelry & Watches > Fashion Jewelry > Charms
  "category:56B4F8B6-8600-4A18-913E-53F2F693EC2C", // Jewelry & Watches > Fashion Jewelry > Rings
  "category:633E1860-7C63-4006-AB35-3FC16BECFA62", // Jewelry & Watches > Fashion Jewelry > Body Jewelry
  "category:89D165E3-EF5F-461D-9DC9-D1041CECEF09", // Jewelry & Watches > Fashion Jewelry > Fashion Jewelry Sets
  "category:95D9F317-1DB3-4E42-A031-02223215B9C5", // Jewelry & Watches > Fashion Jewelry > Necklace & Pendants
  "category:B5525066-3504-4E5C-962F-9C2D8C38F66D", // Jewelry & Watches > Fashion Jewelry > Men's Cuff Links
  "category:D28405AE-66C6-42E6-BFF0-D6FDCB5C083C", // Jewelry & Watches > Fashion Jewelry > Earrings
  "category:391F1C45-D86B-4A92-893E-48C1CA84C461", // Jewelry & Watches > Fine Jewelry > Various Gemstones
  "category:552F095A-904C-40E4-A43B-0CD1CE15D29F", // Jewelry & Watches > Fine Jewelry > 925 Silver Jewelry
  "category:7BCF191E-A4CC-403E-AF46-81370EB3AB19", // Jewelry & Watches > Fine Jewelry > K-Gold
  "category:84ED4B7F-D7C3-412F-AF18-04F25C91985C", // Jewelry & Watches > Fine Jewelry > Pearls Jewelry
  "category:D7CE9827-F50A-4B07-84BF-1BFE44188A1C", // Jewelry & Watches > Fine Jewelry > Fine Earrings
  "category:E403FB8A-B59A-4A81-B776-EBF3343FE3E3", // Jewelry & Watches > Fine Jewelry > Men's Fine Jewelry
  "category:E8B256EF-44F0-4FA0-847B-F104FD29E101", // Jewelry & Watches > Fine Jewelry > Fine Jewelry Sets
  "category:1987B0AD-8C6A-4D02-B5B2-5D94E83B069F", // Jewelry & Watches > Men's Watches > Quartz Watches
  "category:369EB061-A5CD-4F1F-A105-6DAB1D520F49", // Jewelry & Watches > Men's Watches > Mechanical Watches
  "category:3D882765-B20E-4EFD-BFCC-136942A83C4C", // Jewelry & Watches > Men's Watches > Digital Watches
  "category:76B0FCF7-2571-4B64-AE23-82D6A15C4C19", // Jewelry & Watches > Men's Watches > Dual Display Watches
  "category:BF68CA3E-F698-475E-A1AD-C8E4C44D7C8D", // Jewelry & Watches > Men's Watches > Men Sports Watches
  "category:2601070548491632400", // Jewelry & Watches > Women's Watches > Watch Accessories
  "category:9D78B3E3-99F4-4EDA-8C70-2F5B95061CAA", // Jewelry & Watches > Women's Watches > Women Sports Watches
  "category:A044AC0D-BA3B-4967-8300-1BD57F00048E", // Jewelry & Watches > Women's Watches > Dress Watches
  "category:DAE17D16-A15F-445D-AE34-B698F3290E56", // Jewelry & Watches > Women's Watches > Creative Watches
  "category:DC682F4C-BD7E-4DB0-93CB-33B4CD54BE87", // Jewelry & Watches > Women's Watches > Lovers' Watches
  "category:F40CB152-1391-4CA9-9BAE-0316DA2D3D2B", // Jewelry & Watches > Women's Watches > Women's Bracelet Watches
  "category:FBD85934-5409-4EC6-A6B5-FDBF072AA0E2", // Jewelry & Watches > Women's Watches > Children's Watches
  "category:0222F963-84BC-4ED8-87A0-2EE6B7890B53", // Men's Clothing > Underwear & Loungewear > Men's Sleep & Lounge
  "category:12A1288F-063D-427F-BF07-10F53784849B", // Men's Clothing > Underwear & Loungewear > Shorts
  "category:1A3AF8F0-0549-4529-873A-5D109B301643", // Men's Clothing > Underwear & Loungewear > Briefs
  "category:60A76402-BF69-49A3-8FEC-28B9235BED62", // Men's Clothing > Underwear & Loungewear > Robes
  "category:A6A734F9-6F0B-4A9F-9ED4-0D35A9F5B877", // Men's Clothing > Underwear & Loungewear > Man Pajama Sets
  "category:AEEDE316-97ED-442D-AE77-3A444B1AF073", // Men's Clothing > Underwear & Loungewear > Boxers
  "category:E7F165D8-BBE8-4AE3-87E8-999864158243", // Men's Clothing > Underwear & Loungewear > Long Johns
  "category:007F26BA-B50A-4ADA-BD36-2CD341411230", // Men's Clothing > Outerwear & Jackets > Suits & Blazer
  "category:1357252400104214528", // Men's Clothing > Outerwear & Jackets > Men's Sweaters
  "category:1ED06BF8-F5D4-45E5-A95F-D7FC278C7EF3", // Men's Clothing > Outerwear & Jackets > Genuine Leather
  "category:222439DF-4ED5-4DCF-BB22-8FB41607C7D2", // Men's Clothing > Outerwear & Jackets > Man Trench
  "category:2409230540121629100", // Men's Clothing > Outerwear & Jackets > Men's Shirts
  "category:2409230540351618000", // Men's Clothing > Outerwear & Jackets > Men's Jackets
  "category:2502140305411618900", // Men's Clothing > Outerwear & Jackets > Men's Suits
  "category:976399B4-534B-46F0-B18A-62075824A717", // Men's Clothing > Outerwear & Jackets > Man Hoodies & Sweatshirts
  "category:CD1AEB49-F87A-42D2-AD82-77708A8CDFD7", // Men's Clothing > Outerwear & Jackets > Wool & Blends
  "category:E6E0E866-DB80-4EC9-9557-578320427C34", // Men's Clothing > Outerwear & Jackets > Parkas
  "category:F7CF2C2C-A7F5-488B-B457-646028917DF2", // Men's Clothing > Outerwear & Jackets > Down Jackets
  "category:1C592A63-6E0F-4F25-9496-8BDD82BF4281", // Men's Clothing > Accessories > Socks
  "category:2410301013241608600", // Men's Clothing > Accessories > Men's Ties
  "category:37F32196-21BB-49CE-B2D4-80787A5DF276", // Men's Clothing > Accessories > Scarves
  "category:44A3ADE0-A8EC-4101-A8DE-DF42F56EF3F1", // Men's Clothing > Accessories > Man Gloves & Mittens
  "category:C0EFBA18-A36D-48CD-B953-85DDFCB9B1C6", // Men's Clothing > Accessories > Skullies & Beanies
  "category:ECF5842F-2FE6-4DD7-8827-FAA8A1D3D199", // Men's Clothing > Accessories > Belts
  "category:EF619898-429D-49B6-BD66-49057C06259B", // Men's Clothing > Accessories > Man Prescription Glasses
  "category:758FE9DE-16D9-4860-8472-46C5BA460FF7", // Men's Clothing > Bottoms > Pajama Sets
  "category:7D830BF3-03DB-4EBB-8A50-ED5F1231E17A", // Men's Clothing > Bottoms > Man Shorts
  "category:846D76D8-095D-4DD8-89DF-1E48D869F60C", // Men's Clothing > Bottoms > Cargo Pants
  "category:911754C0-443D-4ECF-9083-DF04C907BD81", // Men's Clothing > Bottoms > Man Jeans
  "category:B97A0CAD-6160-485B-A3FD-04EE4493A442", // Men's Clothing > Bottoms > Harem Pants
  "category:C992BFAB-12A9-4C61-A1DA-6E09C926BB81", // Men's Clothing > Bottoms > Casual Pants
  "category:D75F1892-F6F8-4295-966B-CB405B77070A", // Men's Clothing > Bottoms > Sweatpants
  "category:05B15AC3-931A-4A72-9F1D-DC54CBCA51C4", // Men's Clothing > T-Shirts > Geometric
  "category:2502140308291606200", // Men's Clothing > T-Shirts > Men's Long-Sleeved
  "category:521887E1-D6D5-4475-81B7-63B9F72DDFCA", // Men's Clothing > T-Shirts > Striped
  "category:655B8008-6BB9-4AA1-8025-6206ACFF018A", // Men's Clothing > T-Shirts > Solid
  "category:9E77F21D-54E4-41B5-BB97-2CECBEA9DA96", // Men's Clothing > T-Shirts > 3D
  "category:BE11EEDB-B765-4A39-8A3D-F6015FC7A846", // Men's Clothing > T-Shirts > Print
  "category:0203EC28-49AF-49E4-B899-333C0A235BD4", // Men's Clothing > Hats & Caps > Baseball Caps
  "category:243C5278-C220-4110-B2AF-129118F09171", // Men's Clothing > Hats & Caps > Bomber Hats
  "category:3F464061-C4C7-43FE-A3FE-84AD92838E56", // Men's Clothing > Hats & Caps > Berets
  "category:EB891BA4-6F5C-4625-B76A-49504556B127", // Men's Clothing > Hats & Caps > Fedoras
  "category:9F5FDE97-3BE8-4EBE-A8EA-48723A307E37", // Bags & Shoes > Men's Luggage & Bags > Briefcases
  "category:B701FAC3-80F0-43B1-9EA5-2C05C55F582A", // Bags & Shoes > Men's Luggage & Bags > Waist Bags
  "category:C50C5B6E-1517-4CBE-97FE-ECC923C83D35", // Bags & Shoes > Men's Luggage & Bags > Girls Bags
  "category:CDCCB9B1-D5DD-4C20-AF32-101FE427B63C", // Bags & Shoes > Men's Luggage & Bags > Men's Backpacks
  "category:E89AC661-0B9E-4967-A0A3-7B0C6DEDDC7D", // Bags & Shoes > Men's Luggage & Bags > Luggage & Travel Bags
  "category:EA292A58-E696-428B-8BEB-DE105690DDB3", // Bags & Shoes > Men's Luggage & Bags > Crossbody Bags
  "category:F3F4B418-17DF-49A1-AD76-A436B7618FFC", // Bags & Shoes > Men's Luggage & Bags > Man Wallets
  "category:1988B912-7A18-4ED2-B1E1-61ED290A0E82", // Bags & Shoes > Women's Shoes > Woman Boots
  "category:1B559D30-B370-4C8E-8CFD-1E1BC47E217F", // Bags & Shoes > Women's Shoes > Vulcanize Shoes
  "category:2502190401571622500", // Bags & Shoes > Women's Shoes > Women's Insoles
  "category:638284D0-3651-4FC9-9F25-B0A0BA323D83", // Bags & Shoes > Women's Shoes > Pumps
  "category:8F756420-4840-474E-B2D6-6725ED219970", // Bags & Shoes > Women's Shoes > Woman Slippers
  "category:AAB54987-4E92-40C7-B0F5-5E814C1E6980", // Bags & Shoes > Women's Shoes > Woman Sandals
  "category:F35FC838-1CFE-49D1-A8CA-CF7401F9C444", // Bags & Shoes > Women's Shoes > Flats
  "category:0ADE366E-CDF4-47E7-8720-B480220E1BD4", // Bags & Shoes > Women's Luggage & Bags > Woman Wallets
  "category:2410301013451614000", // Bags & Shoes > Women's Luggage & Bags > Women's Crossbody Bags
  "category:2502190501141602700", // Bags & Shoes > Women's Luggage & Bags > Bag Accessories
  "category:33AFFE07-CC46-4557-9FD9-27CC9975BEED", // Bags & Shoes > Women's Luggage & Bags > Evening Bags
  "category:78BCE010-8E22-416F-82E2-6E5C6AE0CECE", // Bags & Shoes > Women's Luggage & Bags > Fashion Backpacks
  "category:7DC7FA45-C8E1-4A2E-BA84-B81FB9CA2815", // Bags & Shoes > Women's Luggage & Bags > Shoulder Bags
  "category:8F3ADC01-68FE-4CBE-BB1D-0DE42A730749", // Bags & Shoes > Women's Luggage & Bags > Totes
  "category:96C833A9-93EC-4D76-B093-3A3B945659C6", // Bags & Shoes > Women's Luggage & Bags > Boys Bags
  "category:CB7C7348-41DC-4AA5-9BD0-CC2D555899BB", // Bags & Shoes > Women's Luggage & Bags > Clutches
  "category:0F0296D6-F057-4FD4-9E06-95D5DBCCE6EB", // Bags & Shoes > Men's Shoes > Man Boots
  "category:11C9DE73-0438-40E2-80B8-72697795C9F2", // Bags & Shoes > Men's Shoes > Formal Shoes
  "category:2502190401401619600", // Bags & Shoes > Men's Shoes > Men's Insoles
  "category:312428E8-5075-4F74-A317-8EB051C0C068", // Bags & Shoes > Men's Shoes > Man Slippers
  "category:B8640E7B-F07D-4C0F-A5CF-8ACC533DA86F", // Bags & Shoes > Men's Shoes > Vulcanize Shoe
  "category:D0E37ED0-65C8-43E3-8B84-C973040DCE9C", // Bags & Shoes > Men's Shoes > Man Sandals
  "category:F419006D-AE55-4691-93FC-52FEBB459DBA", // Bags & Shoes > Men's Shoes > Casual Shoes
  "category:6614840A-DB50-4FBB-80FD-705F4FD59BFA", // Toys, Kids & Babies > Toys & Hobbies > Electronic Pets
  "category:835F7743-8432-4D0F-90F0-E76C89F7C5B7", // Toys, Kids & Babies > Toys & Hobbies > Blocks
  "category:AEABDF3C-35E9-4BDA-8F5B-DA602BC5B9C8", // Toys, Kids & Babies > Toys & Hobbies > RC Helicopters
  "category:DD918287-C279-466A-B9C6-56079DE4B37A", // Toys, Kids & Babies > Toys & Hobbies > Stuffed & Plush Animals
  "category:F18491A9-2F33-4D85-A154-78EE4CD2AD33", // Toys, Kids & Babies > Toys & Hobbies > Action & Toy Figures
  "category:2502190154341624400", // Toys, Kids & Babies > Shoes & Bags > Children's Shoes
  "category:5AF1783E-547C-44E5-AD8A-82B354860BCB", // Toys, Kids & Babies > Shoes & Bags > Boys Shoes
  "category:62A4235C-31EE-40E3-9D61-8F310470FEBC", // Toys, Kids & Babies > Shoes & Bags > School Bags
  "category:929F5F58-AFBB-43AE-B1BB-CC6AA3844530", // Toys, Kids & Babies > Shoes & Bags > Kids Wallets
  "category:C6FBABFE-2E34-4BD8-B643-C3060E9D343B", // Toys, Kids & Babies > Shoes & Bags > Girls Shoes
  "category:C7FEF0C8-C59D-44DC-9715-7C377441ECFE", // Toys, Kids & Babies > Shoes & Bags > Baby's First Walkers
  "category:7BF9295D-69A0-483C-871C-9E3AF2A3496C", // Toys, Kids & Babies > Boys Clothing > Boy Jeans
  "category:8DA1BB63-9FC2-4817-9271-3474CDBDDB30", // Toys, Kids & Babies > Boys Clothing > Boy T-Shirts
  "category:BB0B0BAD-326B-4328-B1BF-319C420DF782", // Toys, Kids & Babies > Boys Clothing > Boy Hoodies & Sweatshirts
  "category:BE16F1EB-5C31-4A1E-B80F-F1905F046E7F", // Toys, Kids & Babies > Boys Clothing > Outerwear & Coats
  "category:C938C806-CB88-46AB-B782-89ECD0B25E25", // Toys, Kids & Babies > Boys Clothing > Boy Clothing Sets
  "category:D91A4505-6495-4DFD-9984-C8E728913127", // Toys, Kids & Babies > Boys Clothing > Boy Accessories
  "category:04D82B39-7CF8-4CA5-ABC9-279181DE7E26", // Toys, Kids & Babies > Baby Clothing > Baby Clothing Sets
  "category:80304DEB-99FB-4E29-9065-A99F732702C4", // Toys, Kids & Babies > Baby Clothing > Baby Rompers
  "category:8F8C7970-3965-4EB6-8E13-ED77EB686DBA", // Toys, Kids & Babies > Baby Clothing > Baby Accessories
  "category:A91DDCDF-A80E-40EE-ADB6-C3CB20CCB07E", // Toys, Kids & Babies > Baby Clothing > Baby Outerwear
  "category:B34957D5-3AF6-4BE7-AC9F-72BAB8433CB6", // Toys, Kids & Babies > Baby Clothing > Baby Dresses
  "category:B81FEFAC-C995-4665-8154-631E447F7236", // Toys, Kids & Babies > Baby Clothing > Baby Pants
  "category:0B08F5C8-0381-446D-A1C0-B90F69F45041", // Toys, Kids & Babies > Baby & Mother > Nappy Changing
  "category:4065FFF7-4AAA-4CFA-B04B-639C93624469", // Toys, Kids & Babies > Baby & Mother > Activity & Gear
  "category:5C374126-AE88-4617-B732-011174077E00", // Toys, Kids & Babies > Baby & Mother > Backpacks & Carriers
  "category:77A1D79C-B67E-42C0-850F-00005042548C", // Toys, Kids & Babies > Baby & Mother > Baby Care
  "category:CBAB567C-28EA-4916-97C9-786EEA80A3B8", // Toys, Kids & Babies > Baby & Mother > Maternity
  "category:1357514957859721216", // Toys, Kids & Babies > Girls Clothing > Girls Underwear
  "category:2601070549181635500", // Toys, Kids & Babies > Girls Clothing > Girls' Pants
  "category:5795C34B-0DF0-4838-A78C-C125AA3BED18", // Toys, Kids & Babies > Girls Clothing > Family Matching Outfits
  "category:5CC68C6B-8D69-41B2-838A-A98CB7DDD744", // Toys, Kids & Babies > Girls Clothing > Sleepwear & Robes
  "category:6ED3E32C-89DD-4DD1-A991-FEAA4F3C1BFD", // Toys, Kids & Babies > Girls Clothing > Tops & Tees
  "category:713CBA54-B38E-4C86-9323-1252113E437F", // Toys, Kids & Babies > Girls Clothing > Girl Clothing Sets
  "category:88856603-65DA-419C-8C64-4C1E91A9E983", // Toys, Kids & Babies > Girls Clothing > Girl Accessories
  "category:C421D769-76CC-4515-909E-4E7167EE6ABE", // Toys, Kids & Babies > Girls Clothing > Girl Dresses
  "category:24A29AC9-8B9B-4552-AF5E-431E6CF47C67", // Sports & Outdoors > Sneakers > Running Shoes
  "category:3928EB2C-04C4-4862-BCBD-A4987005A629", // Sports & Outdoors > Sneakers > Dance Shoes
  "category:4B83DB4C-2D1F-4FA4-8844-FC39C6DBD60B", // Sports & Outdoors > Sneakers > Skateboarding Shoes
  "category:5F140735-E3D7-46A0-A28D-34607B05B720", // Sports & Outdoors > Sneakers > Hiking Shoes
  "category:9DA4624F-A8A2-4DC1-9088-81877A4944F2", // Sports & Outdoors > Sneakers > Soccer Shoes
  "category:C8FD79F7-DF24-495F-BE12-5F8585A8E5ED", // Sports & Outdoors > Sneakers > Basketball Shoes
  "category:02FB2558-F014-4E0A-A2FE-30BE514A2B01", // Sports & Outdoors > Other Sports Equipment > Musical Instruments
  "category:2D818FE8-522E-4102-B659-F807564251ED", // Sports & Outdoors > Other Sports Equipment > Hunting
  "category:8B8C7FFB-6686-4994-B6DB-E5B8C1AAC9A6", // Sports & Outdoors > Other Sports Equipment > Skiing & Snowboarding
  "category:FD5E95E1-C8DC-4CBD-A203-8BCF3BA951B9", // Sports & Outdoors > Other Sports Equipment > Golf
  "category:0653C2F4-A393-4BD1-B903-7B0569960868", // Sports & Outdoors > Swimming > One-Piece Suits
  "category:2605290527531628800", // Sports & Outdoors > Swimming > Swimming Goggles
  "category:2608190746231637900", // Sports & Outdoors > Swimming > Inflatable Raft
  "category:56F1151E-2544-4044-BB41-03081A532B2F", // Sports & Outdoors > Swimming > Bikini Sets
  "category:5E554D7C-64F3-4457-82AA-B0483EED26FB", // Sports & Outdoors > Swimming > Two-Piece Suits
  "category:76C86F19-2411-450E-8F69-DDE1DC6580E9", // Sports & Outdoors > Swimming > Men's Swimwear
  "category:7B7C97C3-34E3-4DC6-A639-FB7FA421E146", // Sports & Outdoors > Swimming > Cover-Ups
  "category:9CFD57D3-3BEB-498F-85F1-C752C4937D75", // Sports & Outdoors > Swimming > Children's Swimwear
  "category:2410301013021610400", // Sports & Outdoors > Cycling > Scooters
  "category:2502140309251616200", // Sports & Outdoors > Cycling > Cycling Gloves
  "category:3D0169CF-0F24-4EEA-948E-E48C3980862E", // Sports & Outdoors > Cycling > Bicycle Helmets
  "category:7992143D-A8B2-4A05-A4E4-7F4AF73AA577", // Sports & Outdoors > Cycling > Cycling Eyewear
  "category:A0A24BC7-F4F4-4090-9D83-6ECA1F4A78FD", // Sports & Outdoors > Cycling > Bicycle Frames
  "category:BE08AC4E-D953-413F-93FC-452F635E73EC", // Sports & Outdoors > Cycling > Cycling Jerseys
  "category:FF18DE9F-3D6A-48A0-A246-EF5B1D0D4E0E", // Sports & Outdoors > Cycling > Bicycles
  "category:5A053E55-5D18-42EF-A4E7-B08AEA4D9B2F", // Sports & Outdoors > Sportswear > Jerseys
  "category:8E8CE199-A134-45B1-9EDE-0D4F122F4568", // Sports & Outdoors > Sportswear > Outdoor Shorts
  "category:AB04A021-C988-476D-88E7-3CAAE3019D9E", // Sports & Outdoors > Sportswear > Hiking Jackets
  "category:FE1DB733-120C-4506-B990-107EAC5E62E5", // Sports & Outdoors > Sportswear > Pants
  "category:11E0FCD6-AD17-4F72-B5FF-8F8C79F85CE5", // Sports & Outdoors > Fishing > Fishing Reels
  "category:1210D5B0-E172-47F8-8ADA-E3280624F5A5", // Sports & Outdoors > Fishing > Rod Combos
  "category:B27D0790-81A0-484A-9D92-0AFBA04FDA31", // Sports & Outdoors > Fishing > Fishing Rods
  "category:E2019E0B-EDC1-4B90-8C65-EE6A87AF7E73", // Sports & Outdoors > Fishing > Fishing Lines
  "category:40CC2ED1-8998-4515-9139-787CC25D42A7", // Consumer Electronics > Accessories & Parts > Digital Cables
  "category:599DFE31-C6AD-42D2-93AA-762126BBA475", // Consumer Electronics > Accessories & Parts > Home Electronic Accessories
  "category:66D0D817-353B-492E-87A5-024091FF9000", // Consumer Electronics > Accessories & Parts > Audio & Video Cables
  "category:6DB79FAF-593D-4F52-B6FF-AB1D14331862", // Consumer Electronics > Accessories & Parts > Charger
  "category:A0D39205-3770-4F0B-91BD-65E711263577", // Consumer Electronics > Accessories & Parts > Batteries
  "category:AD2B299F-EC10-4209-998A-8916AE4D4900", // Consumer Electronics > Accessories & Parts > Digital Gear Bags
  "category:0AC6B44A-12CC-456F-831F-54064C77D303", // Consumer Electronics > Home Audio & Video > Projectors
  "category:0F932A8E-47CB-4CB6-B7C3-C4D9F7CF62EC", // Consumer Electronics > Home Audio & Video > Television
  "category:3A557A5A-FDAF-48BF-A989-3ED90B9ED228", // Consumer Electronics > Home Audio & Video > TV Receivers
  "category:872FA218-4F48-4F03-8FEE-ADE7CF21BC45", // Consumer Electronics > Home Audio & Video > Audio Amplifiers
  "category:D6C23AAE-B8EE-481C-9B61-34557971D45F", // Consumer Electronics > Home Audio & Video > Home Audio & Video
  "category:D8515A8C-ECAC-422B-9963-14D7B07E10DB", // Consumer Electronics > Home Audio & Video > TV Sticks
  "category:11D33F89-9B90-4D1A-B977-DE229BAA7E86", // Consumer Electronics > Smart Electronics > Wearable Devices
  "category:36F73513-6A5A-445D-87F9-BF3D6629E649", // Consumer Electronics > Smart Electronics > Smart Home Appliances
  "category:4336FAFE-B9C9-4673-8706-BCFAE1448DA2", // Consumer Electronics > Smart Electronics > Smart Wearable Accessories
  "category:895CF515-0F6B-481D-8A32-604EDCBEFBED", // Consumer Electronics > Smart Electronics > Smart Wristbands
  "category:C83EF2A0-8FA3-4713-9901-2FD6E4554D97", // Consumer Electronics > Smart Electronics > Smart Watches
  "category:E95322D2-FF23-4837-A0C0-0CA686B9F062", // Consumer Electronics > Smart Electronics > Smart Remote Controls
  "category:11D96803-A0A3-4175-B49B-2102EC285965", // Consumer Electronics > Camera & Photo > Photo Studio
  "category:907BBB40-C131-4D3C-BA05-794D47EEBC90", // Consumer Electronics > Camera & Photo > Camera Drones
  "category:A2B55BEF-9B7D-44A0-8E80-A14FFFBBBD94", // Consumer Electronics > Camera & Photo > Camera & Photo Accessories
  "category:AA40156F-A334-475E-9CA0-7E5520645980", // Consumer Electronics > Camera & Photo > Digital Cameras
  "category:AD21D6F7-42CB-44E7-89B2-542692C7D101", // Consumer Electronics > Camera & Photo > Action Cameras
  "category:DE5A9724-8B92-404F-B15E-1FCAD6594BAF", // Consumer Electronics > Camera & Photo > Camcorders
  "category:2F6CCFAA-853F-41EF-8B91-24028A333948", // Consumer Electronics > Video Games > Handheld Game Players
  "category:56892B7E-0C59-4DAB-8336-57C6CA548043", // Consumer Electronics > Video Games > Video Game Consoles
  "category:A8EBE688-6787-4ECF-8E5A-8802AC9C2135", // Consumer Electronics > Video Games > Stickers
  "category:8FD4CA46-AA88-4CDC-8EBA-EBD8412152E2", // Consumer Electronics > Portable Audio & Video > Microphones
  "category:C1AB7563-AED4-44D8-9F01-05BD91C65307", // Consumer Electronics > Portable Audio & Video > Speakers
  "category:EE64B306-1A1F-4879-A080-BF0ACA4400A9", // Consumer Electronics > Portable Audio & Video > VR & AR Devices
  "category:F34292A3-2774-4380-9ADF-78F90AB90863", // Consumer Electronics > Portable Audio & Video > MP3 Players
  "category:7E431502-1275-4FF3-A236-B97C107C3AFA", // Home Improvement > Outdoor Lighting > Flashlights & Torches
  "category:A33B0665-E26F-4870-B2B3-B13B4C36EE66", // Home Improvement > Outdoor Lighting > Floodlights
  "category:E6271C99-8F7B-457D-AE11-3950081DD093", // Home Improvement > Outdoor Lighting > Underwater Lights
  "category:2601070550031612900", // Home Improvement > Tools > Home Improvement Materials
  "category:4D7853CE-9E1C-4103-A06F-46401827A535", // Home Improvement > Tools > Measurement & Analysis
  "category:4E013A02-FB26-4CA4-998C-85CC07623984", // Home Improvement > Tools > Welding & Soldering Supplies
  "category:52500EBD-C120-4C0E-9EF8-0F381E530633", // Home Improvement > Tools > Welding Equipment
  "category:924090C3-8179-437F-8219-37582113FB08", // Home Improvement > Tools > Tools Storage
  "category:964AB089-A154-4971-9A4F-DB9C57E06854", // Home Improvement > Tools > Machine Tools & Accessories
  "category:9FC79C6B-AE70-472C-B8F8-D62479F0D03E", // Home Improvement > Tools > Power Tools
  "category:C9F154F8-5782-40E7-B749-3CF89763F16D", // Home Improvement > Tools > Woodworking Machinery
  "category:CDB10A90-3D34-4396-99B2-919E7CAD4B53", // Home Improvement > Tools > Garden Tools
  "category:02EA33AA-4174-497D-86F4-D4FF9E525B81", // Home Improvement > Home Appliances > Personal Care Appliances
  "category:3633986F-83D2-4A6F-8F4D-79EE2CF77B8F", // Home Improvement > Home Appliances > Cleaning Appliances
  "category:36686698-230D-46F9-A076-8CC61AE36CE3", // Home Improvement > Home Appliances > Air Conditioning Appliances
  "category:4D91D172-D6D0-429E-AABC-6F3325A273A6", // Home Improvement > Home Appliances > Home Appliance Parts
  "category:A028998B-C8CF-4533-BBE4-E04FA244CDC6", // Home Improvement > Home Appliances > Kitchen Appliances
  "category:02795B1D-0E81-4201-B6D5-19A2605DEC10", // Home Improvement > Indoor Lighting > Chandeliers
  "category:0591D043-4EFC-494A-9901-358197CC3D18", // Home Improvement > Indoor Lighting > Pendant Lights
  "category:36C55794-4437-4782-B8CF-D265C12CA4E5", // Home Improvement > Indoor Lighting > Downlights
  "category:D6A70719-5E93-40E6-AE8B-A060D667A17B", // Home Improvement > Indoor Lighting > Ceiling Lights
  "category:255A489E-8518-4E31-AC84-A2E8EB645C78", // Automobiles & Motorcycles > Exterior Accessories > Car Stickers
  "category:ED1BECF0-0B39-41EE-968C-2948FED771C3", // Automobiles & Motorcycles > Exterior Accessories > Other Exterior Accessories
  "category:ED8B5070-DA72-451A-A0BF-DBE65FDA465E", // Automobiles & Motorcycles > Exterior Accessories > Car Covers
  "category:090E48F4-B406-438B-9EBF-D52450AC370A", // Automobiles & Motorcycles > Interior Accessories > Floor Mats
  "category:2601070551481626500", // Automobiles & Motorcycles > Interior Accessories > Car Perfume
  "category:309854A6-BDC2-4F52-80D8-93E5109B3A53", // Automobiles & Motorcycles > Interior Accessories > Key Case for Car
  "category:3627FAE5-F4A4-4227-8066-A7D460BA6E21", // Automobiles & Motorcycles > Tools, Maintenance & Care > Diagnostic Tools
  "category:77A90826-779B-47DD-AB79-8FEE91AE0A3E", // Automobiles & Motorcycles > Tools, Maintenance & Care > Paint Care
  "category:D24CEB99-1ABB-4643-B0B6-33C60AF9B101", // Automobiles & Motorcycles > Tools, Maintenance & Care > Other Maintenance Products
  "category:10B94E89-4E22-4BC8-8E6C-9A5CB2119F03", // Automobiles & Motorcycles > Car Electronics > Vehicle Camera
  "category:4B2ED078-B253-4105-98A2-1203875448F5", // Automobiles & Motorcycles > Car Electronics > Car Monitors
  "category:5D2C4AD8-AF51-4258-A329-45A675E2805D", // Automobiles & Motorcycles > Car Electronics > Vehicle GPS
  "category:5F6BBD36-AFDE-4433-81D1-8684781E04DE", // Automobiles & Motorcycles > Car Electronics > Car Mirror Video
  "category:A3E67E41-8A5C-449F-8C22-739889760AAD", // Automobiles & Motorcycles > Car Electronics > Car Radios
  "category:B39B6F95-9C89-4D6C-9E98-1633DA6A51CF", // Automobiles & Motorcycles > Car Electronics > GPS Trackers
  "category:B43C754E-838C-4028-99E7-D3D0E029C68C", // Automobiles & Motorcycles > Car Electronics > Car Multimedia Player
  "category:BCC009E7-B5FF-4E4B-8D1D-7DE5B5DBFAE0", // Automobiles & Motorcycles > Car Electronics > Alarm Systems & Security
  "category:C7B399B2-4D26-4363-8062-C6F451DA55B3", // Automobiles & Motorcycles > Car Electronics > Jump Starter
  "category:11B12208-A434-467B-8AD3-DC65E32EC2E5", // Automobiles & Motorcycles > Motorcycle Accessories & Parts > Lighting
  "category:45EA5F91-6654-48C5-8D3A-0E5E97156F16", // Automobiles & Motorcycles > Motorcycle Accessories & Parts > Exhaust & Exhaust Systems
  "category:482DBC73-CA1B-4FF5-A943-D282D7FBC18F", // Automobiles & Motorcycles > Motorcycle Accessories & Parts > Motor Brake System
  "category:4FB5AA23-AA52-4928-A653-616ED3347074", // Automobiles & Motorcycles > Motorcycle Accessories & Parts > Motorcycle Seat Covers
  "category:628E44C8-73BF-4D4C-87C9-0B4F9A60D0C3", // Automobiles & Motorcycles > Motorcycle Accessories & Parts > Other Motorcycle Accessories
  "category:683FC820-3B12-4F92-A250-FF213D8D3899", // Automobiles & Motorcycles > Motorcycle Accessories & Parts > Helmet Headset
  "category:9EB55782-830D-41A5-B29C-B5A13520923E", // Automobiles & Motorcycles > Motorcycle Accessories & Parts > Body & Frame
  "category:28508884-954A-4F76-83BC-FAEA0E0C43FE", // Automobiles & Motorcycles > Auto Replacement Parts > Interior Parts
  "category:3166F1D4-5213-42D7-A2B6-670ACF0D489A", // Automobiles & Motorcycles > Auto Replacement Parts > Car Brake System
  "category:9F6B73A9-0E4F-4EE9-978F-69984CF3E300", // Automobiles & Motorcycles > Auto Replacement Parts > Spark Plugs & Ignition System
  "category:C8B7A95E-0E98-41F8-892B-35B5679713A6", // Automobiles & Motorcycles > Auto Replacement Parts > Automobiles Sensors
  "category:CAE924E7-EB56-4299-A5B0-8DB86C9ECB52", // Automobiles & Motorcycles > Auto Replacement Parts > Exterior Parts
  "category:CB255FA6-9B4C-4542-82CC-F774DE8F8C68", // Automobiles & Motorcycles > Auto Replacement Parts > Other Replacement Parts
  "category:E987126C-FF3D-4BCF-B496-40990D39D2F8", // Automobiles & Motorcycles > Auto Replacement Parts > Car Lights
  "category:FF672D98-F632-4C18-ABA3-E86C9C8951FE", // Automobiles & Motorcycles > Auto Replacement Parts > Windscreen Wipers & Windows
  "category:82643737-E055-4FDF-AD69-4E2C3FB6970B", // Phones & Accessories > Mobile Phone Accessories > Lenses
  "category:0480D511-C923-4F7A-90F2-435F439DFE00", // Phones & Accessories > Cases & Covers > Huawei Cases
  "category:1EE2EA4E-87BC-4108-BBF3-0A98A4A1EF89", // Phones & Accessories > Cases & Covers > Cases For iPhone 6 & 6 Plus
  "category:2CF32BF2-246D-4EC7-A060-6835C7EFD4AD", // Phones & Accessories > Cases & Covers > Wallet Cases
  "category:496A6FD1-4D2C-4E96-93B3-1BEBF5D7DA34", // Phones & Accessories > Cases & Covers > Cases For iPhone 7 & 7 Plus
  "category:4E8B1C9C-3126-4115-A5CA-357A8C164AD2", // Phones & Accessories > Cases & Covers > Galaxy S8 Cases
  "category:65AC23D3-BA63-438B-B8FE-71E117D717AF", // Phones & Accessories > Cases & Covers > IPhone X Cases
  "category:7CB75550-C920-47A8-8A65-27C34ED1C05E", // Phones & Accessories > Cases & Covers > Galaxy S7 Cases
  "category:7FD2D2BD-852D-4028-870E-AEB73594A95E", // Phones & Accessories > Cases & Covers > Cases For iPhone 8 & 8 Plus
  "category:948E69C1-D825-4797-B7F9-8D4FC69A20DA", // Phones & Accessories > Cases & Covers > Xiaomi Cases
  "category:DD47EFC1-E65E-469A-94DA-658707A124B3", // Phones & Accessories > Cases & Covers > Flip Cases
  "category:E6C70353-4E58-4253-A840-3760667A9BE4", // Phones & Accessories > Cases & Covers > Waterptoof Cases
  "category:F77E8C4C-649A-4553-BD44-7604FADBB0BD", // Phones & Accessories > Cases & Covers > Leather Cases
  "category:14CC2DBB-21D3-4D3B-A263-75BF069ED074", // Phones & Accessories > Mobile Phone Parts > SIM Card & Tools
  "category:2C46D1EB-148D-4DF3-8F23-EC0C5D5FDC1D", // Phones & Accessories > Mobile Phone Parts > Mobile Batteries
  "category:3F222BC3-4864-487B-8E89-CE516D55638B", // Phones & Accessories > Mobile Phone Parts > Housings
  "category:4C9F6BA4-70BB-49BC-A350-3D5E4E685B84", // Phones & Accessories > Mobile Phone Parts > LCDs
  "category:5FE5E389-0B85-4592-A08D-B4AD79B164D4", // Phones & Accessories > Mobile Phone Parts > Flex Cables
  "category:FF1E0375-F5BF-40D9-8B18-708F79D52E44", // Phones & Accessories > Mobile Phone Parts > Touch Panel
  "category:0AADEC4E-024A-41DF-8801-4A0204F0E568", // Phones & Accessories > Mobile Phones > Quad Core
  "category:20278181-7942-4E22-B3CB-7CDFEE89297E", // Phones & Accessories > Mobile Phones > Single SIM Card
  "category:40FFAFDA-47CD-473A-B654-94D1923B15CF", // Phones & Accessories > Mobile Phones > Dual SIM Card
  "category:B1C9BC0B-A019-48C5-A06A-F25FB45DD9A9", // Phones & Accessories > Mobile Phones > 3GB RAM
  "category:D0E7FF56-E94C-460D-8DB1-6695458475F4", // Phones & Accessories > Mobile Phones > Octa Core
  "category:F22F83A5-633C-4269-85A7-3FE844BD555F", // Phones & Accessories > Mobile Phones > 5-inch Display
  "category:874B7C94-D225-43FE-AB79-FFAF1B800651", // Computer & Office > Office Electronics > Printer Supplies
  "category:C7365895-913A-4078-9946-681EFD45D2B8", // Computer & Office > Office Electronics > 3D Printers
  "category:D8BBE038-9ECD-4698-8CB1-DE63E27F33C7", // Computer & Office > Office Electronics > 3D Pens
  "category:E33443F7-144C-4CBE-8D34-C1B6256A6325", // Computer & Office > Office Electronics > Printers
  "category:F8024D10-AB96-4558-AC79-C49625F768DA", // Computer & Office > Office Electronics > Scanners
  "category:0598E853-9BF7-4939-A571-2407E819C91E", // Computer & Office > Security & Protection > Alarm & Sensor
  "category:0ACCE01C-2C83-4767-B9E8-736B7E0CC38D", // Computer & Office > Security & Protection > Fire Protection
  "category:0B50EC4B-F78C-4D2D-839C-4767D6B4B7C7", // Computer & Office > Security & Protection > Workplace Safety Supplies
  "category:28F0E5A1-0A9A-43C5-8197-F1420A9BD10B", // Computer & Office > Security & Protection > Door Intercom
  "category:BB57B72C-A8C6-40FF-BCBB-EAE0251273C6", // Computer & Office > Security & Protection > Surveillance Products
  "category:4D3B9582-E92E-46BF-B00E-715E70FB4742", // Computer & Office > Storage Devices > SSD
  "category:591E8920-019B-42FA-AE0B-420052E6C4F0", // Computer & Office > Storage Devices > USB Flash Drives
  "category:76B88FB8-9B37-4B55-AA09-082C5627DFE8", // Computer & Office > Storage Devices > HDD Enclosures
  "category:7E65A403-CF6E-4B55-96FF-B7C3C376A47A", // Computer & Office > Storage Devices > Memory Cards
  "category:C62BC6BF-BA2B-41ED-AB12-599A6D7FCAA5", // Computer & Office > Storage Devices > External Hard Drives
  "category:24FAA1AB-BF10-41ED-8405-A9FA53031B3A", // Computer & Office > Tablet & Laptop Accessories > Tablet LCD Screens
  "category:3F3EFC96-82B8-44C1-BF7A-2E3E7083A875", // Computer & Office > Tablet & Laptop Accessories > Laptop Batteries
  "category:87A618B5-7CB0-4AF7-BCF8-9E9455F06B7E", // Computer & Office > Tablet & Laptop Accessories > Tablet Cases
  "category:EDC3EDAF-1ED7-4776-8416-E9F8F0A5B4C6", // Computer & Office > Tablet & Laptop Accessories > Tablet Accessories
  "category:1E9A3E86-7E5A-439E-9B33-CBD495421F0B", // Computer & Office > Laptop & Tablets > Phone Call Tablets
  "category:25E64DFD-1ED3-4171-86CD-0C2F40052F3B", // Computer & Office > Laptop & Tablets > 2 in 1 Tablets
  "category:7D962F30-E20E-4DE9-8911-EB8AB078FB23", // Computer & Office > Laptop & Tablets > Laptops
  "category:D190FBF9-A352-48BD-9F4B-B6AB432988E5", // Computer & Office > Laptop & Tablets > Tablets
  "category:E3963C40-89BE-46AC-985D-A86FA417F6B8", // Computer & Office > Laptop & Tablets > Gaming Laptops
  "category:4F7EE88B-4209-42E8-A501-5F634B58BB35", // Computer & Office > Networking > Modem-Router Combos
  "category:76CD1BD4-2A0A-4D72-913C-6DAADD7E9EDB", // Computer & Office > Networking > Wireless Routers
  "category:9A33970D-F4BC-48EC-BEAB-FEC19C130963", // Computer & Office > Networking > Networking Tools
  "category:A77A4E59-D931-4BBE-9D48-FF995C481B66", // Computer & Office > Networking > 3G Modems
  "category:C019C59C-C274-44F9-B04B-5520F1EBE5FA", // Computer & Office > Networking > Network Cards
  "category:2410110339311602900", // Pet Supplies > Pet Toys > Pet Chase Toys
  "category:2410110339451623300", // Pet Supplies > Pet Toys > Pet Chew Toys
  "category:2410110340411608400", // Pet Supplies > Pet Toys > Pet Toy Set
  "category:2410110340531618900", // Pet Supplies > Pet Toys > Pet Plush Toys
  "category:2410110341061612000", // Pet Supplies > Pet Drinking & Feeding > Pet Bowls
  "category:2410110341331606800", // Pet Supplies > Pet Drinking & Feeding > Pet Drinking Tools
  "category:2410110341451628800", // Pet Supplies > Pet Drinking & Feeding > Pet Feeding Tools
  "category:2410110352471611400", // Pet Supplies > Pet Collars, Harnesses & Accessories > Pet Leashes
  "category:2410110352591600400", // Pet Supplies > Pet Collars, Harnesses & Accessories > Pet Harnesses
  "category:2410110353301600600", // Pet Supplies > Pet Collars, Harnesses & Accessories > Pet Collar, Leash & Harness Sets
  "category:2410110354491625800", // Pet Supplies > Pet Groomings > Pet Hair Removers & Combs
  "category:2410110355491614000", // Pet Supplies > Pet Furnitures > Cat Scratching Posts
  "category:2410110356161627200", // Pet Supplies > Pet Furnitures > Cat Trees & Condos
  "category:2410110357511615700", // Pet Supplies > Pet Bedding > Pet Nests
  "category:2410110358051626100", // Pet Supplies > Pet Bedding > Pet Beds
  "category:2409230854411618700", // Home, Garden & Furniture > Arts, Crafts & Sewing > Decor Paintings
  "category:621F9C38-814C-40C2-9F9D-7CE12DB8FB4C", // Home, Garden & Furniture > Festive & Party Supplies > Christmas Decoration Supplies
  "category:7C8E809A-460A-4F50-8A2F-B62AD010BFF8", // Home, Garden & Furniture > Kitchen, Dining & Bar > Bakeware
  "category:BEDFD1CC-E7CC-438F-9050-D7737904203D", // Home, Garden & Furniture > Kitchen, Dining & Bar > Barware
  "category:CF330457-0E5B-4FAF-9BAE-7D2C247BD8DE", // Home, Garden & Furniture > Kitchen, Dining & Bar > Drinkware
  "category:E448A723-43DC-4BD8-A9AD-2FB9699338B4", // Home, Garden & Furniture > Kitchen, Dining & Bar > Cooking Tools
  "category:56845C3D-4D9E-4729-B5D4-6D7DE310C031", // Home, Garden & Furniture > Home Storage > Kitchen Storage
  "category:87CF251F-8D11-4DE0-A154-9694D9858EB3", // Home, Garden & Furniture > Home Storage > Home Office Storage
  "category:C1394E10-1EDF-4107-AA93-F142B44C3136", // Home, Garden & Furniture > Home Storage > Storage Bottles & Jars
  "category:EADB666A-12A5-4FA1-AD1F-BC351A7E7AF5", // Health, Beauty & Hair > Nail Art & Tools > Nail Art Kits
  "category:2502140903111619100", // Health, Beauty & Hair > Hair & Accessories > Headband & Hair Band & Hairpin
  "category:A30E8F55-DC2C-4842-9372-91B96DEFDCC2", // Health, Beauty & Hair > Makeup > Makeup Brushes
  "category:2502140311201613700", // Health, Beauty & Hair > Beauty Tools > Mirrors
  "category:AB11F624-D292-4A8E-9284-BD368B893A2C", // Health, Beauty & Hair > Beauty Tools > Face Skin Care Tools
  "category:C20B25A2-348C-48C8-A2C8-FE33749A40DE", // Sports & Outdoors > Other Sports Equipment > Fitness & Bodybuilding
  "category:EA851596-F20F-4AA5-8869-4BB5CA1968DC", // Sports & Outdoors > Other Sports Equipment > Camping & Hiking
  "category:161FA128-487C-4451-8B49-CB81B5A30A54", // Sports & Outdoors > Cycling > Bicycle Lights
  "category:79F47CD1-F813-4B4D-8D21-2B35966FBA66", // Sports & Outdoors > Sportswear > Sports Accessories
  "category:937A06CE-ECCC-4C7D-A270-B216DE612AC0", // Sports & Outdoors > Sportswear > Sports Bags
  "category:37C76B77-3E08-456A-B184-4516E7D6EE81", // Sports & Outdoors > Fishing > Fishing Tackle Boxes
  "category:9704D88F-46A0-49F6-98C4-929AE91941F5", // Sports & Outdoors > Fishing > Fishing Lures
  "category:A9B643D0-7AA9-4703-A59B-D01C4526CDF9", // Consumer Electronics > Home Audio & Video > Projectors & Acessories
  "category:1F23F16D-0A39-4D38-AB9C-1F21EEDEBEDD", // Consumer Electronics > Video Games > Gamepads
  "category:A96C59E8-C39A-4C8E-BA75-5B4AA347FCCC", // Consumer Electronics > Video Games > Joysticks
  "category:DAECCC3B-13D8-4978-86A8-61D3DF186134", // Consumer Electronics > Portable Audio & Video > Earphones & Headphones
  "category:DFFFDEDF-42F8-4D1F-B0A3-6B6744F7C1D3", // Home Improvement > LED Lighting > LED Spotlights
  "category:EDB5F43E-EAC0-489A-8355-5188EAB72D08", // Home Improvement > Outdoor Lighting > String Lights
  "category:F9749558-9C47-4612-9411-88FF301DB7AD", // Home Improvement > Outdoor Lighting > Solar Lamps
  "category:55795653-09E8-4EE6-B477-1E30E7A601B2", // Home Improvement > Tools > Hand Tools
  "category:7B18EF9A-B48E-4917-84AF-624919C32CA6", // Home Improvement > Tools > Tool Sets
  "category:538CB48E-B7A0-46F7-B5A2-BB8183247B23", // Home Improvement > Indoor Lighting > Night Lights
  "category:AC4A8F93-27FF-4531-8394-53E97F02159D", // Home Improvement > Indoor Lighting > Wall Lamps
  "category:2601070551311618400", // Automobiles & Motorcycles > Interior Accessories > Car Aromatherapy
  "category:5559DD57-7F12-44BC-9C29-9E9BD1CDB029", // Automobiles & Motorcycles > Interior Accessories > Steering Covers
  "category:808A409E-8E16-43A8-879A-153672135DB9", // Automobiles & Motorcycles > Interior Accessories > Automobiles Seat Covers
  "category:D44C3391-0AF1-455A-A671-29214DA68F27", // Automobiles & Motorcycles > Interior Accessories > Stowing Tidying
  "category:00E6FC51-B865-4D50-9EF9-21E7050F5653", // Automobiles & Motorcycles > Tools, Maintenance & Care > Car Washer
  "category:2A64C22F-F04A-4AAA-9C1C-8AF89323FB63", // Automobiles & Motorcycles > Car Electronics > DVR & Dash Camera
  "category:00134C46-B7DF-4500-A3D9-ABB7B779EFD0", // Phones & Accessories > Mobile Phone Accessories > Cables
  "category:491E5474-524C-4666-BDD7-4E35E38900EA", // Phones & Accessories > Mobile Phone Accessories > Power Bank
  "category:51D68796-F1B5-4BDC-B9E0-32C3D9FF6994", // Phones & Accessories > Mobile Phone Accessories > Screen Protectors
  "category:9170B3F9-5B9C-4C39-8CD6-7DC00E481D47", // Phones & Accessories > Mobile Phone Accessories > Holders & Stands
  "category:B200FABB-A76B-4750-9957-FEA3DCB21F1F", // Phones & Accessories > Mobile Phone Accessories > Chargers
  "category:0B52E7DF-CBBD-4C4C-A43D-46B53056313C", // Phones & Accessories > Cases & Covers > Patterned Cases
  "category:C19F0351-2A98-43FF-BEA2-952BA6F75997", // Phones & Accessories > Cases & Covers > Silicone Cases
  "category:2252588B-72E3-4397-8C92-7D9967161084", // Computer & Office > Office Electronics > Office & School Supplies
  "category:2502190343061609600", // Computer & Office > Office Electronics > Computer Tablet Accessories
  "category:74B144C9-321D-4E78-986C-757BA551DD8C", // Computer & Office > Tablet & Laptop Accessories > Laptop Bags & Cases
];
