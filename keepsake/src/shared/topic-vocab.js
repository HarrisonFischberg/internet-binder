// More vocabulary for collections named for a topic (tools/qa/sorter-lab.mjs, variants "vocab-*"). Used
// through the switches in categorizer.js's LAB object; the app ships the vocab-best set (categorizer.js
// SHIPPED: every addition but vocabCurious and vocabTokens, and of the new topics only Road trip). Written from first principles: the words people put in posts about each topic and
// the names they give such collections, not from any test caption.

// More names a person gives a collection for a topic (switch: vocabAliases). normalizeName drops
// "ideas", "stuff", "things", "my", "the", "and", so "Photography and Video ideas" is "photography video".
export const EXTRA_ALIASES = {
  AI: ['AI news', 'AI hacks', 'AI tips', 'LLMs', 'GPT', 'Generative AI'],
  Comedy: ['Comedy', 'Lmao', 'Hilarious', 'Laughs', 'Haha', 'Meme', 'Funny videos', 'Funnies'],
  'Food & cooking': ['Meals', 'Meal', 'Dinner', 'Dinners', 'Baking', 'Snacks', 'Foodie', 'Cook', 'Eat', 'Eating', 'Food to make', 'To cook'],
  Fitness: ['Fit', 'Lifting', 'Exercises', 'Running', 'Yoga', 'Gym workouts'],
  Business: ['Entrepreneur', 'Hustle', 'Marketing', 'Startup', 'Startup ideas', 'Biz', 'Small business', 'Ecommerce', 'Ideas to build'],
  'Art & design': ['Artwork', 'Illustration', 'Painting', 'Graphic design', 'Art inspo'],
  Programming: ['Programming', 'Developer', 'Web dev', 'Web development', 'Software engineering', 'Code tips'],
  Money: ['Wealth', 'Financial', 'Stocks', 'Budget', 'Budgeting', 'Saving', 'Savings', 'Money tips', 'Crypto', 'Investments'],
  Travel: ['Vacation', 'Vacations', 'Destinations', 'Bucket list', 'Wanderlust', 'Adventures', 'Trip ideas', 'Getaways', 'Places to visit'],
  Fashion: ['Style', 'Outfits', 'Outfit', 'Clothes', 'Clothing', 'Fits', 'OOTD', 'Wardrobe', 'Menswear', 'Womenswear'],
  Beauty: ['Skincare', 'Skin care', 'Makeup', 'Hair', 'Nails'],
  Health: ['Wellness', 'Healthy', 'Healthy living', 'Nutrition', 'Mental health', 'Longevity', 'Self care', 'Healthy habits', 'Biohacking'],
  Garden: ['Gardening', 'Plants', 'Houseplants', 'Yard', 'Backyard'],
  Home: ['House', 'Interior', 'Interiors', 'Decor', 'Home decor', 'Apartment', 'Dream home', 'Home improvement', 'Interior design', 'Renovation'],
  Music: ['Songs', 'Playlist', 'Playlists', 'Concerts', 'New music'],
  'Photo & video': ['Photography', 'Photo', 'Photos', 'Video', 'Videos', 'Photography and video', 'Photo and video', 'Videography', 'Filmmaking', 'Content', 'Content creation', 'Reels', 'Cinematography', 'Photo video'],
  Parenting: ['Kids', 'Baby', 'Family', 'Mom life', 'Dad life', 'Toddler', 'Motherhood'],
  Pets: ['Dogs', 'Dog', 'Cats', 'Cat', 'Puppy', 'Animals'],
  Outdoors: ['Hiking', 'Hikes', 'Camping', 'Adventure', 'Outdoor', 'Nature', 'Climbing'],
  Cars: ['Car', 'Vehicles', 'Auto', 'Trucks'],
  Books: ['Reading', 'To read', 'Reading list'],
  'Video games': ['Games', 'Gaming'],
  Tech: ['Gadgets', 'Technology'],
};

// More phrases per topic (switch: vocabWords). Ambiguous single words are written as phrases.
export const EXTRA_WORDS = {
  AI: ['Grok', 'xAI', 'Meta Llama', 'Mistral', 'DeepSeek', 'Qwen', 'Hugging Face', 'ElevenLabs', 'Runway ML', 'Kling', 'Veo', 'Nano Banana', 'Replit', 'RAG pipeline', 'fine-tuning', 'AGI', 'chatbot', 'chatbots', 'custom GPT', 'AI automation', 'AI workflow', 'AI video', 'AI image', 'AI images', 'AI art', 'AI generated', 'AI-generated', 'text to video', 'text to image', 'image generation', 'agentic', 'large language model', 'language model', 'Ollama', 'LM Studio', 'local LLM', 'open weights', 'Meta AI', 'aiart', 'aivideo', 'aiautomation', 'chatgpttips', 'claudeai', 'openai'],
  Programming: ['coder', 'coders', 'programmer', 'programmers', 'software development', 'software engineering', 'web development', 'webdev', 'HTML', 'CSS', 'Tailwind', 'Next.js', 'Vue', 'Svelte', 'SwiftUI', 'Kotlin', 'algorithm', 'algorithms', 'data structures', 'LeetCode', 'command line', 'CLI', 'VS Code', 'VSCode', 'Neovim', 'debugging', 'deploy', 'deployment', 'Supabase', 'Firebase', 'Vercel', 'AWS', 'serverless', 'localhost', 'npm', 'JSON', 'regex', 'IDE', 'Xcode', 'full stack', 'fullstack', 'tech stack', 'pull request', 'Stack Overflow', 'React.js', 'ReactJS', 'React Native', 'Rust lang', '100daysofcode', 'codinglife', 'softwareengineer', 'webdeveloper'],
  Comedy: ['hilarious', 'lmao', 'lmfao', 'meme', 'memes', 'joke', 'jokes', 'comedian', 'comedians', 'skit', 'skits', 'parody', 'satire', 'relatable', 'dad joke', 'dad jokes', 'punchline', 'crying laughing', 'funny video', 'funnyvideos', 'funnymemes', 'comedyvideos', 'sarcasm', 'comedy sketch', 'sketch comedy', 'roast battle'],
  'Food & cooking': ['tacos', 'salad', 'soup', 'chicken', 'salmon', 'shrimp', 'beef', 'tofu', 'dessert', 'desserts', 'cake', 'brownies', 'pancakes', 'smoothie', 'sandwich', 'burger', 'noodles', 'dumplings', 'sushi', 'brunch', 'foodie', 'yummy', 'delicious', 'tasty', 'ingredients', 'tbsp', 'tsp', 'tablespoon', 'teaspoon', 'minced garlic', 'olive oil', 'air fryer', 'one pot', 'sheet pan', 'slow cooker', 'crockpot', 'instant pot', 'marinade', 'preheat', 'meal ideas', 'dinner ideas', 'easy dinner', 'weeknight', 'snack', 'snacks', 'foodporn', 'foodblogger', 'easyrecipes', 'healthyrecipes', 'bakery', 'cuisine', 'vegan', 'vegetarian', 'gluten free', 'cookie recipe'],
  Health: ['protein', 'gut health', 'supplements', 'supplement', 'vitamin', 'vitamins', 'magnesium', 'creatine', 'omega-3', 'fiber', 'blood sugar', 'glucose', 'insulin', 'cortisol', 'hormones', 'hormone', 'inflammation', 'fasting', 'intermittent fasting', 'metabolism', 'weight loss', 'fat loss', 'calories', 'posture', 'back pain', 'stretching', 'burnout', 'breathwork', 'cold plunge', 'sauna', 'dopamine', 'nervous system', 'immune system', 'healthy', 'wellness', 'wellbeing', 'well-being', 'self care', 'selfcare', 'holistic', 'dietitian', 'nutritionist', 'physical therapy', 'physiotherapy', 'cholesterol', 'heart health', 'brain health', 'hydration', 'electrolytes', 'healthy habits', 'healthtips', 'mentalhealth', 'guthealth', 'healthyliving'],
  Fitness: ['exercise', 'exercises', 'leg day', 'glutes', 'abs', 'core workout', 'push day', 'pull day', 'upper body', 'lower body', 'full body workout', 'home workout', 'dumbbell', 'dumbbells', 'barbell', 'bench press', 'pull-ups', 'pull ups', 'push-ups', 'pushups', 'lunges', 'hypertrophy', 'progressive overload', 'personal trainer', 'gains', 'zone 2', 'VO2 max', 'half marathon', 'run club', 'runners', 'gymtok', 'fitfam', 'gymlife', 'fitnessmotivation'],
  Money: ['credit card', 'credit cards', 'credit score', 'debt', '401k', 'Roth IRA', 'IRA', 'HYSA', 'high yield savings', 'high-yield savings', 'compound interest', 'dividend', 'dividends', 'net worth', 'wealth', 'millionaire', 'financial freedom', 'financial independence', 'emergency fund', 'paycheck', 'salary', 'passive income', 'interest rate', 'S&P 500', 'brokerage', 'Vanguard', 'Fidelity', 'real estate', 'rental property', 'money tips', 'personalfinance', 'financialfreedom', 'frugal', 'save money', 'saving money', 'savings account', 'APY', 'budgeting tips', 'monthly budget'],
  Business: ['business idea', 'business ideas', 'small business', 'smallbusiness', 'branding', 'personal brand', 'customers', 'revenue', 'profit', 'profits', 'dropshipping', 'Amazon FBA', 'print on demand', 'agency', 'freelance', 'freelancer', 'freelancing', 'clients', 'make money online', 'monetize', 'monetization', 'niche', 'MVP', 'product market fit', 'solopreneur', 'bootstrapped', 'MRR', 'ARR', 'pitch deck', 'investors', 'venture capital', 'B2B', 'cold email', 'cold outreach', 'lead generation', 'sales funnel', 'copywriting', 'e-commerce', 'online business', 'online store', 'business owner', 'business owners', 'CEO', 'co-founder', 'cofounder', 'side business', 'startup idea', 'app idea', 'vending machine', 'vending machines', 'laundromat', 'entrepreneurship', 'entrepreneurs', 'businesstips', 'sidehustle', 'startuplife'],
  Travel: ['vacation', 'vacations', 'destination', 'destinations', 'beach', 'beaches', 'island', 'islands', 'resort', 'all-inclusive', 'Airbnb', 'hidden gem', 'hidden gems', 'bucket list', 'passport', 'travel tips', 'traveltips', 'travelgram', 'wanderlust', 'solo travel', 'backpacker', 'layover', 'sightseeing', 'tourist', 'tourists', 'day trip', 'weekend getaway', 'getaway', 'Europe', 'Mexico', 'Bali', 'Thailand', 'Iceland', 'Greece', 'Portugal', 'Spain', 'Costa Rica', 'Hawaii', 'Barcelona', 'Lisbon', 'Amsterdam', 'Rome', 'Kyoto', 'Seoul', 'national park', 'old town', 'travel guide', 'where to stay', 'places to visit', 'must visit', 'must-see', 'walking tour', 'city tour', 'food tour', 'tour guide'],
  Home: ['home decor', 'homedecor', 'living room', 'bedroom', 'bathroom', 'kitchen remodel', 'renovation', 'remodel', 'home makeover', 'decorating', 'decor ideas', 'cozy', 'rug', 'sofa', 'couch', 'shelving', 'declutter', 'decluttering', 'cleaning hack', 'cleaning tips', 'home hack', 'home hacks', 'home organization', 'paint color', 'accent wall', 'curtains', 'renter friendly', 'rental friendly', 'homeowner', 'homeowners', 'first home', 'new home', 'my home', 'our home', 'house tour', 'home tour', 'my house', 'our house', 'new house', 'interiordesign', 'homeinspo', 'small space', 'small spaces'],
  Music: ['singer', 'singing', 'vocals', 'vocalist', 'songwriter', 'songwriting', 'musician', 'musicians', 'guitarist', 'pianist', 'drummer', 'chords', 'chord progression', 'riff', 'playlist', 'Spotify', 'Apple Music', 'vinyl record', 'record player', 'turntable', 'new single', 'acoustic', 'live music', 'setlist', 'music festival', 'beatmaking', 'Ableton', 'FL Studio', 'music production', 'music producer', 'DJ', 'remix', 'karaoke', 'orchestra', 'choir', 'violin', 'cello', 'saxophone', 'ukulele', 'bassist', 'bass guitar', 'bassline', 'drum kit', 'synthesizer', 'newmusic', 'musicproducer', 'cover song', 'song cover', 'acoustic cover', 'guitar cover', 'piano cover', 'type beat', 'singersongwriter'],
  Fashion: ['ootd', 'fit check', 'fitcheck', 'outfit ideas', 'outfit inspo', 'how to style', 'styling', 'stylist', 'capsule wardrobe', 'layering', 'old money', 'quiet luxury', 'menswear', 'mens fashion', 'womens fashion', 'street style', 'streetstyle', 'thrifted', 'blazer', 'trousers', 'sweater', 'trench coat', 'what to wear', 'outfitideas', 'mensfashion', 'styleinspo', 'fashioninspo', 'style tips', 'style inspo', 'personal style', 'style guide', 'clothing haul', 'try on haul', 'try-on haul', 'thrift haul'],
  Garden: ['gardener', 'houseplant', 'plant care', 'plant parent', 'raised bed', 'raised beds', 'tomatoes', 'seedlings', 'seed starting', 'sowing', 'pruning', 'harvest', 'perennials', 'succulents', 'monstera', 'pothos', 'propagate', 'propagation', 'repotting', 'potting soil', 'soil', 'fertilizer', 'mulch', 'composting', 'herb garden', 'flower bed', 'permaculture', 'homestead', 'homesteading', 'gardentok', 'plantsofinstagram', 'gardeningtips', 'grow your own', 'growyourown'],
  Parenting: ['mom life', 'momlife', 'dad life', 'motherhood', 'fatherhood', 'newborn', 'infant', 'kiddo', 'kiddos', 'my son', 'my daughter', 'preschool', 'daycare', 'bedtime routine', 'potty training', 'tantrum', 'tantrums', 'breastfeeding', 'postpartum', 'sleep training', 'screen time', 'gentle parenting', 'parents', 'parenthood', 'toddlers', 'momtok', 'parentingtips', 'girl dad', 'new dad', 'family life'],
  'Photo & video': ['photographers', 'photo tips', 'photography tips', 'photo ideas', 'photoshoot', 'photo shoot', 'portrait', 'portraits', 'street photography', 'landscape photography', 'film photography', '35mm', 'shot on iPhone', 'shotoniphone', 'iPhone photography', 'phone photography', 'composition', 'golden hour', 'blue hour', 'aperture', 'shutter speed', 'ISO', 'focal length', 'bokeh', 'tripod', 'gimbal', 'b-roll', 'broll', 'transition', 'transitions', 'cinematic', 'video ideas', 'reel ideas', 'content ideas', 'content creation', 'content creator', 'videography', 'videographer', 'video editing', 'CapCut', 'Premiere Pro', 'DaVinci Resolve', 'Final Cut', 'After Effects', 'color grading', 'color grade', 'LUT', 'LUTs', 'timelapse', 'hyperlapse', 'slow motion', 'drone shot', 'FPV', 'camera settings', 'lighting setup', 'softbox', 'shot list', 'camera angle', 'camera angles', 'Lightroom presets', 'photographytips', 'videoediting', 'contentcreator', 'filmmaker', 'cinematographer', 'Leica'],
};

// Phrases that match far outside their topic in posts (switch: vocabTrim): "cover" (a book cover),
// "roast" (roast chicken), "sketch" (a drawing), "grow" (grow your business), "home" (home workout),
// "tour" (house tour), "budget" (budget-friendly), "Apple" (apple pie), "React" (the verb). Each is
// replaced by EXTRA_WORDS phrases that keep the meaning.
export const TRIM = {
  Music: ['cover', 'beat', 'beats', 'bass', 'producer'],
  Comedy: ['sketch', 'roast'],
  Garden: ['grow', 'growing', 'seeds'],
  Home: ['home', 'house'],
  Travel: ['tour'],
  Money: ['budget', 'savings'],
  Fashion: ['style', 'haul'],
  Programming: ['React', 'Rust'],
  Tech: ['Apple'],
  Parenting: ['dad', 'family'],
  Fitness: ['running'],
  'DIY & making': ['tools', 'build', 'fix'],
  Space: ['space'],
  Cars: ['drive', 'engine'],
  Books: ['library'],
};

// New topics (switch: vocabTopics): catch-all names people really use that have no topic.
export const EXTRA_TOPICS = [
  ['Road trip', ['road trip', 'road trips', 'roadtrip', 'roadtrips', 'road tripping', 'scenic drive', 'scenic route', 'scenic byway', 'national park', 'national parks', 'state park', 'campground', 'campsite', 'RV', 'van life', 'vanlife', 'overlanding', 'Route 66', 'pit stop', 'rest stop', 'worth the drive', 'worth the stop', 'overlook', 'viewpoint', 'trailhead', 'hot springs', 'day trip', 'weekend trip', 'canyon', 'Moab', 'Yellowstone', 'Yosemite', 'Zion', 'Grand Canyon', 'Big Sur', 'Pacific Coast Highway', 'roadtripping', 'nationalparks']],
  ['Products', ['Amazon find', 'Amazon finds', 'amazonfinds', 'amazon must haves', 'amazonmusthaves', 'TikTok made me buy it', 'tiktokmademebuyit', 'must have', 'must-have', 'must haves', 'must-haves', 'game changer', 'game-changer', 'best purchase', 'best purchases', 'favorite purchase', 'worth every penny', 'worth the money', 'product', 'products', 'gadget', 'gadgets', 'invention', 'inventions', 'Kickstarter', 'unboxing', 'product review', 'kitchen gadgets', 'useful products', 'things I bought', 'you need this', 'dupe', 'dupes', 'founditonamazon']],
];
export const EXTRA_TOPIC_ALIASES = {
  'Road trip': ['Roadtrip', 'Road trip', 'Road trips', 'Roadtrips', 'Road tripping'],
  Products: ['Nice products', 'Cool products', 'Products', 'Product', 'Cool stuff', 'Things to buy', 'To buy', 'Buy', 'Wants', 'Shopping', 'Finds', 'Cool finds', 'Amazon finds', 'Nice things'],
};

// "Interesting" and its kin (switch: vocabCurious): posts that explain or reveal something.
export const CURIOUS_TOPIC = ['Interesting', ['did you know', 'didyouknow', 'fun fact', 'fun facts', 'funfacts', 'fascinating', 'mind blowing', 'mind-blowing', 'mindblowing', 'today I learned', 'turns out', 'little known', 'most people don\'t know', 'you didn\'t know', 'the reason why', 'the story of', 'history of', 'psychology', 'documentary', 'explained', 'science', 'history']];
export const CURIOUS_ALIASES = ['Interesting', 'Cool', 'Fascinating', 'Did you know', 'Facts', 'Fun facts', 'Mind blowing', 'Learn'];

// A collection named for one topic also takes a close topic's words when no other collection is named
// for that one (switch: vocabBorrow): a Health collection holds fitness posts while there is no Fitness.
export const RELATED = {
  Health: ['Fitness'],
  Fitness: ['Health'],
  'Road trip': ['Travel', 'Outdoors'],
  Travel: ['Outdoors'],
  Fashion: ['Shoes'],
  'Food & cooking': ['Coffee'],
  Home: ['Garden'],
  Garden: ['Home'],
  'Photo & video': [],
  AI: [],
  Programming: [],
};

// Shopping-taxonomy strong words that are everyday words or slang in a social post (switch: vocabSocial):
// they count as ordinary keywords there. "switch" (make the switch), "record" (a record, record a video),
// "drill" (workout drills), "level" (level up), "ring" (ring light), "shorts" (YouTube Shorts), "cap" (no cap).
export const SOCIAL_SOFT = new Set(['switch', 'record', 'drill', 'level', 'ring', 'monitor', 'speaker', 'shorts', 'cap', 'controller', 'console', 'mouse', 'tablet', 'square', 'vice', 'router', 'suit', 'tee', 'tops', 'bottoms', 'dress', 'puzzle', 'comic', 'album', 'cooler', 'mirror', 'hammer', 'clamp', 'clamps', 'gift', 'gifts', 'present for', 'scrub', 'shave', 'tent', 'sheets', 'brow', 'blush', 'foundation', 'planer', 'jigsaw', 'van', 'rv', 'camper']);

// Lab additions to the shopping taxonomy's aliases (switch: vocabTax): an instrument collection is the
// Music & Instruments category. With vocabTax a name that two categories share ("Music": Books & Media
// and Music & Instruments) goes to the category whose own name it is.
export const TAX_ALIASES = { music: ['guitar', 'guitars', 'piano', 'drums', 'instruments', 'synths'] };
