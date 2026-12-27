'use strict';

const BOT_NAME   = 'Dike';
const PREFIX     = '-';
const OWNER_ID   = process.env.OWNER_ID || '';

const OWO_BOT_ID = '408785106942164992';
const BANNED_FROM_REWARD_ROLE_ID = '1538240107121999904';

const DEFAULT_EMBED_COLOR   = 0x8B0000;
const SOFT_WHITE_COLOR      = 0xF2EEF7;
const MINIMAL_EMBED_COLOR   = 0x18191C;
const DEFAULT_WELCOME_COLOR = 3702768;
const COLOR_SUCCESS = 0x2ECC71;
const COLOR_WARNING = 0xF1C40F;
const COLOR_DANGER  = 0xE74C3C;
const COLOR_WEEKLY  = 0x9B59B6;
const COLOR_MUTED   = 0x95A5A6;
const COLOR_INFO    = 0x5865F2;

const COMPONENTS_V2_FLAG = 32768; // MessageFlags.IsComponentsV2 (1 << 15)
const EPHEMERAL_FLAG     = 64;    // MessageFlags.Ephemeral (1 << 6)

const BUMP_COOLDOWN_MS = 2 * 60 * 60 * 1000; // 2 hours

// Centralized Dike monochrome gothic emoji registry — bound directly to your
// uploaded Discord Developer Portal Application Emojis (overridable via /setup emojis).
const EMOJIS = {
  // Decorative Framing & Spaced Dividers
  swirlL:     '<:dike_swirl_l:1578147562979065947>',
  swirlR:     '<:dike_swirl_r:1578147566246432791>',
  sparkle:    '<:dike_sparkle:1578147543932739624>',
  starOut:    '<:dike_star_out:1578147548084834385>',
  twinkle:    '<a:dike_twinkle:1578147574093844562>',
  wingL:      '<a:dike_wing_l:1578147599356141681>',
  wingR:      '<a:dike_wing_r:1578147605681020948>',
  braceL:     '<:dike_brace_l:1578147406900494488>',
  braceR:     '<:dike_brace_r:1578147412286115940>',
  ribbonW:    '<:dike_ribbon_w:1578147522923335791>',
  loop:       '<:dike_loop:1578147491046760550>',
  swordL:     '<:dike_sw_l:1578147552002318366>',
  swordM:     '<:dike_sw_m:1578147555609677835>',
  swordR:     '<:dike_sw_r:1578147559413780562>',
  dagger:     '<:dike_dagger:1578147447891427459>',
  crossFil:   '<:dike_cross_fil:1578147439909671013>',
  rose:       '<:dike_rose:1578147527088152596>',
  mail:       '<a:dike_mail:1578147498273542264>',
  globe:      '<a:dike_globe:1578147475255201912>',
  excl:       '<:dike_excl:1578147465952231576>',
  cards:      '<:dike_cards:1578147424881344542>',
  checkBlk:   '<:dike_check_blk:1578147428702625913>',
  lockS:      '<:dike_lock_s:1578147487477403768>',

  // Core UI & Vouch
  seal:       '<:dike_seal:1578147536479457280>',
  vouched:    '<a:dike_vouched:1578147589017051136>',
  cross:      '<:dike_cross:1578147436226937043>',
  warn:       '<:dike_warn:1578147592959955166>',
  crown:      '<:dike_seal:1578147536479457280>',
  scroll:     '<:dike_scroll:1578147531454681159>',
  pin:        '<:dike_pin:1578147518590492682>',

  // Bump & OwO Milestones
  bump:       '<:bump:1579262059542225076>',
  bumpWave:   '<a:dike_bump_wave:1578147420695568404>',
  bumpReady:  '<a:dike_bump_ready:1578147416547528825>',
  milestone:  '<a:dike_milestone:1578147507307806870>',

  // Pray/Curse
  pcevent:    '<:dike_pcevent:1578147514992033862>',

  // Lottery
  coin:       '<:dike_coin:1578147432318107849>',
  cowoncy:    '<:cowoncy:1578653665990811829>',
  dikebill:   '<:dikebill:1579453079290650775>',
  lotto:      '<:dike_lotto:1578147494897123468>',

  // Whois & Utility Icons
  roles:      '<:roles:1578655633123844218>',

  // Server Boosts
  whiteBoost:      '<:white_boost:1578699442565947482>',
  utilityBoosting: '<a:utility_boosting:1578699439378534501>',

  // Giveaways & Tickets
  giveaway:   '<:giveaway:1579133275371216916>',
  gwy:        '<:gwy:1581982834049028136>',
  ggGiveaway: '<a:gg_giveaway:1581981589728919562>',
  giveaway2:  '<:Giveaway2:1581981579356667924>',
  gwyMembers: '<:gwy_members:1581991693022920784>',
  dwnMessage: '<:dwn_message:1581997049384149043>',
  ticket:     '<:ticket:1579133272401903796>',

  // Kanna
  kanna1:     '<:kanna1:1579185478484361388>',
  kanna2:     '<:kanna2:1579185623804281035>',
  kanna3:     '<:kanna3:1579185661267681372>',

  // Animated Server Panel & Expression Emojis
  yey:        '<a:yey:1579235497111195894>',
  noted:      '<a:noted:1579235257754853516>',
  plove:      '<:plove:1579268370929418351>',
  kittybow:   '<a:kittybow:1579268366722404523>',
  whiteflame: '<:whiteflame:1579268362293350502>',
  zheart:     '<a:zheart:1579464727002611742>',
  zsip:       '<a:zsip:1579464746841804961>',

  // Role Embed Icons
  shop:       '<:dike_shop:1578147540430495794>',
  bell:       '<:dike_bell:1578147403385675917>',
  gift:       '<:dike_gift:1578147470049943704>',
  announce:   '<:dike_announce:1578147399698747493>',
  event:      '<:dike_event:1578147462361780337>',
  distorted:  '<:dike_distorted:1578147451934875668>',
  updates:    '<:dike_updates:1578147581488402513>',
  minigame:   '<:dike_minigame:1578147511368163468>',

  // Hunt Event & Monthly Event
  sword:        '<:dike_sword:1578147570507710474>',
  huntSpam:     '<:dike_hunt_spam:1578147479298244690>',
  huntbot:      '<:huntbot:1579256615570505900>',
  lock:         '<:dike_lock:1578147483530567762>',
  unlock:       '<:dike_unlock:1578147577868718090>',
  dragon:       '<:dike_dragon:1578147457555112046>',
  tierMytic:    '<:m_:1578462940519080086>',
  tierLegend:   '<a:l_:1578462910710026310>',
  tierGem:      '<a:g_:1578462913935450124>',
  tierCommon:   '<:c_:1578462937335463996>',
  tierUncommon: '<:u_:1578462934538133595>',
  tierRare:     '<:r_:1578462931744587922>',
  tierEpic:     '<:e_:1578462929085399100>',
  tierFabled:   '<a:f_:1578462907371356170>',
  tierHidden:   '<a:h_:1578462903076528230>',
  tierDistorted:'<a:d_:1578462898034835570>',
  tierBot:      '<a:b_:1578462893660184729>',
  tierCP:       '<a:cp:1579253183954423930>',
  tierSpecial:  '<:s_:1579260625488580638>',
  fabledBox:    '<a:flb:1579260369665523742>',
  fabledStar:   '<a:fstar:1579260181714436237>',
  weaponShards: '<:ws:1579260174735253646>',
  cookieRep:    '<a:rep:1579260170691940573>',

  // Soft-White Style (rabbits, white bows, ribbons, bears, hearts from 3-softwhite-portal-emojis/)
  softBunnyHeart:  '<:soft_bunny_heart:1578336686688182355>',
  softBunnyHappy:  '<:soft_bunny_happy:1578336683697512568>',
  softBunnyShy:    '<:soft_bunny_shy:1578336701083029575>',
  softBunnyLine:   '<:soft_bunny_line:1578336690043617380>',
  softBunnyPop:    '<:soft_bunny_pop:1578336698063130694>',
  softBunnyLove:   '<:soft_bunny_love:1578336694984511632>',
  softBowSatin:    '<:soft_bow_satin:1578336674251931658>',
  softBowTwin:     '<a:soft_bow_twin:1578336680396595220>',
  softBowPearl:    '<:soft_bow_pearl:1578336667868332083>',
  softBowFluffy:   '<:soft_bow_fluffy:1578336655298007060>',
  softBowRibbon:   '<:soft_bow_ribbon:1578336670887976960>',
  softBowLine:     '<:soft_bow_line:1578336660683366400>',
  softBowMini:     '<:soft_bow_mini:1578336664559026177>',
  softBowDouble:   '<:soft_bow_double:1578336649644085308>',
  softBowSilk:     '<:soft_bow_silk:1578336677234085908>',
  softBear:        '<:soft_bear:1578336640261292122>',
  softBearHappy:   '<:soft_bear_happy:1578336643578863626>',
  softBearYes:     '<:soft_bear_yes:1578336646758268988>',
  softPaw:         '<:soft_paw:1578336736168251392>',
  softHeartLace:   '<:soft_heart_lace:1578336711128125531>',
  softHeartPearl:  '<:soft_heart_pearl:1578336714718711859>',
  softHeartGloss:  '<a:soft_heart_gloss:1578336707546452008>',
  softHeartWire:   '<:soft_heart_wire:1578336732154433576>',
  softHeartSpark:  '<:soft_heart_sparkle:1578336728685617232>',
  softStarGlow:    '<:soft_star_glow:1578336739330621481>',
  softStarsTrio:   '<:soft_stars_trio:1578336742682005575>',
  softFlare:       '<:soft_flare:1578336703817457664>',
  softBallet:      '<a:soft_ballet:1578336637044400232>',
  softWingSmL:     '<a:soft_wing_sm_l:1578336746788225095>',
  softWingSmR:     '<a:soft_wing_sm_r:1578336749627641877>',

  // Moderation & Clean Utility Logs
  modHammer:  '<:mod_hammer:1578417107111247922>',
  modBanRed:  '<:mod_ban_red:1578417100303892500>',
  modBan:     '<a:mod_ban:1578417096591810710>',
  modKick:    '<a:mod_kick:1578417118129684540>',
  modMute:    '<:mod_mute:1578417143404302447>',
  modNoPerms: '<a:mod_no_perms:1578417146478723152>',
  modDelete:  '<:mod_delete:1578417104019791926>',
  modInfo:    '<:mod_info:1578417110407839874>',
  modWarn:    '<:mod_warn:1578417156029423706>',
  modLock:    '<:mod_lock:1578417121757499526>',
  modUnlock:  '<:mod_unlock:1578417152636223590>',
  modMail:    '<:mod_mail:1578417125087912093>',
  modMic:     '<:mod_mic:1578417134260719738>',
  modMicOff:  '<:mod_mic_off:1578417137968750752>',
  modRedLine: '<:mod_red_line:1578417149633101955>',

  // Leaderboard Ranks (1st, 2nd, 3rd) & Boss Lock
  lb1:        '<:lb1:1578377961994850334>',
  lb2:        '<:lb2:1578377965933170808>',
  lb3:        '<:lb3:1578377969712365628>',
  bossAlert:  '<a:dike_boss_alert:1578417239944732763>',

  // Verified OwO Grind Tracking
  estimate:    '<a:Estimate:1580014895871561859>',
  sectionGood: '<:SectionGood:1580015829066584164>',
  sectionAvg:  '<:SectionAvg:1580015825778249818>',
  sectionBad:  '<:SectionBad:1580015822024347659>',
};

const DEFAULT_BANNERS = {
  help:        'https://i.postimg.cc/T3jY6Tt2/help-banner.png',
  vouch:       'https://i.postimg.cc/Hk0sgT6c/vouch-banner.png',
  leaderboard: 'https://i.postimg.cc/pXMHwFMf/download-(9).jpg',
  hunt:        'https://i.postimg.cc/6pV5XBMx/hunt-banner.jpg',
  lottery:     'https://i.postimg.cc/Mp0KSz9q/lottery-banner.jpg',
  bump:        'https://i.postimg.cc/Hk0sgT6D/bump-banner.jpg',
  praycurse:   'https://i.postimg.cc/YCNqHtdp/praycurse-banner.jpg',
  config:      'https://i.postimg.cc/RZ1VBvg9/config-banner.png',
  roles:       'https://i.postimg.cc/q7qXTDJH/owo-town-selfrole-banner.gif',
  divider:     'https://i.postimg.cc/SxLNhmg0/dike-divider.png',
  welcome:     'https://i.postimg.cc/DwQyT7xz/welcome-banner.jpg',
};

const LOTTERY_SEED              = 1_000_000;
const DEFAULT_LOTTERY_MIN_ENTRY = 100_000;

const HUNT_TIER_ANIMALS = {
  gem:       ['gcamel', 'gfish', 'gpanda', 'gshrimp', 'gspider'],
  legendary: ['gdeer', 'gfox', 'glion', 'gowl', 'gsquid'],
  mytic:     ['dragon', 'unicorn', 'snowman2', 'ghost', 'dove'],
};
const HUNT_MYTIC_UNICODE = ['\u{1F409}', '\u{1F984}', '\u{26C4}', '\u{1F47B}', '\u{1F54A}'];
const HUNT_TIER_ALIASES = {
  m: 'mytic', mytic: 'mytic',
  l: 'legendary', legendary: 'legendary',
  g: 'gem', gem: 'gem',
};
const HUNT_BOUNTY_PRIZE = { mytic: '100K', legendary: '200K', gem: '275K' };
const HUNT_PING_ROLE_ID = '1518502678248816680';
const HUNT_EVENT_TIERS  = ['mytic', 'legendary', 'gem'];
const HUNT_ALIASES      = new Set(['wh', 'w h', 'owoh', 'owo h', 'whunt', 'w hunt', 'owohunt', 'owo hunt']);

const DEFAULT_DIVIDERS = [
  'https://i.postimg.cc/fL2Dpfk0/gif1.gif',
  'https://i.postimg.cc/Yq1qqgss/gif2.gif',
  'https://i.postimg.cc/TPSXcYsg/gif3.gif',
  'https://i.postimg.cc/sDcdNJLN/gif4.gif',
  'https://i.postimg.cc/15HhjKdT/gif5.gif',
  'https://i.postimg.cc/VLRQVFhZ/gif6.gif',
  'https://i.postimg.cc/HngRSJ9x/gif7.gif',
  'https://i.postimg.cc/2yDMHq75/gif8.gif',
  'https://i.postimg.cc/RhByP3LV/gif9.gif',
  'https://i.postimg.cc/qq592mtJ/gif10.gif',
  'https://i.postimg.cc/j5k81DRG/gif11.gif',
  'https://i.postimg.cc/sxht9Y5b/gif12.gif',
  'https://i.postimg.cc/k4cVMS2j/gif13.gif',
  'https://i.postimg.cc/Gh020zg0/gif14.gif',
  'https://i.postimg.cc/jjjq612y/gif16.gif',
  'https://i.postimg.cc/C5bwLTrg/gif17.gif',
  'https://i.postimg.cc/3rG8ZmrK/gif18.gif',
  'https://i.postimg.cc/QdWGV4Vn/gif19.webp',
  'https://i.postimg.cc/43kCc69h/gif20.gif',
];

const IGNORE_CATEGORIES = {
  owotracking: { label: 'OwO Tracking',        description: 'Daily/weekly owo/uwu counts and milestones' },
  grinding:    { label: 'Grinding Tracker',    description: 'Grind session timer, 15m alert, and grinder log' },
  vouch:       { label: 'Vouch Tracking',      description: 'Vouch & payout channel auto-detection' },
  donation:    { label: 'Donation Tracking',   description: 'Cowoncy donation counting in donation channel' },
  praycurse:   { label: 'Pray/Curse Tracking', description: 'Pray/curse event confirmations' },
  huntevent:   { label: 'Hunt Events',         description: 'Hunt bounty detection in channel' },
  lottery:     { label: 'Lottery Tracking',    description: 'Lottery cowoncy entry tracking' },
  sticky:      { label: 'Sticky Messages',     description: 'Automatic sticky message reposting' },
  leveling:    { label: 'Leveling',            description: 'Live message counting for member levels' },
  economy:     { label: 'Dike Economy',        description: 'Cookie, clover, and 500 Registered OwO Dike Coin rewards' },
};

const ECON_COWONCY_PER_COIN        = 5000;
const ECON_CONVERSION_BLOCK        = 100;
const ECON_DEFAULT_MIN_INTERVAL    = 30;  // minutes
const ECON_DEFAULT_MAX_INTERVAL    = 300; // 5 hours
const DROP_PING_ROLE_ID            = '1579475508322635787';

const ECON_RARITY_ORDER = ['common', 'rare', 'epic', 'mythic', 'legendary', 'fable', 'hidden'];
const ECON_RARITY_META = Object.freeze({
  common:    { key: 'common',    label: 'Common',    emojiKey: 'tierCommon',    sourceKey: 'drop_common',    defaultChance: 55,  defaultReward: 1 },
  rare:      { key: 'rare',      label: 'Rare',      emojiKey: 'tierRare',      sourceKey: 'drop_rare',      defaultChance: 25,  defaultReward: 2 },
  epic:      { key: 'epic',      label: 'Epic',      emojiKey: 'tierEpic',      sourceKey: 'drop_epic',      defaultChance: 12,  defaultReward: 3 },
  mythic:    { key: 'mythic',    label: 'Mythic',    emojiKey: 'tierMytic',     sourceKey: 'drop_mythic',    defaultChance: 5,   defaultReward: 4 },
  legendary: { key: 'legendary', label: 'Legendary', emojiKey: 'tierLegend',    sourceKey: 'drop_legendary', defaultChance: 2,   defaultReward: 5 },
  fable:     { key: 'fable',     label: 'Fable',     emojiKey: 'tierFabled',    sourceKey: 'drop_fable',     defaultChance: 0.8, defaultReward: 8 },
  hidden:    { key: 'hidden',    label: 'Hidden',    emojiKey: 'tierHidden',    sourceKey: 'drop_hidden',    defaultChance: 0.2, defaultReward: 10 },
});

const ECON_ACTIVITY_ORDER = ['cookie', 'clover', 'daily500'];
const ECON_DEFAULT_SOURCES = Object.freeze({
  cookie:         { label: 'Send a Cookie',       reward: 5,  enabled: true, isDaily: true },
  clover:         { label: 'Send a Clover',       reward: 2,  enabled: true, isDaily: true },
  daily500:       { label: 'Claim 500 Registered OwO', reward: 5,  enabled: true, isDaily: true },
  drop_common:    { label: 'Common Drop',         reward: 1,  enabled: true, isDaily: false },
  drop_rare:      { label: 'Rare Drop',           reward: 2,  enabled: true, isDaily: false },
  drop_epic:      { label: 'Epic Drop',           reward: 3,  enabled: true, isDaily: false },
  drop_mythic:    { label: 'Mythic Drop',         reward: 4,  enabled: true, isDaily: false },
  drop_legendary: { label: 'Legendary Drop',      reward: 5,  enabled: true, isDaily: false },
  drop_fable:     { label: 'Fable Drop',          reward: 8,  enabled: true, isDaily: false },
  drop_hidden:    { label: 'Hidden Drop',         reward: 10, enabled: true, isDaily: false },
});

module.exports = {
  BOT_NAME, PREFIX, OWNER_ID, OWO_BOT_ID, BANNED_FROM_REWARD_ROLE_ID,
  EMOJIS, DEFAULT_BANNERS,
  DEFAULT_EMBED_COLOR, SOFT_WHITE_COLOR, MINIMAL_EMBED_COLOR, DEFAULT_WELCOME_COLOR, COLOR_SUCCESS, COLOR_WARNING, COLOR_DANGER, COLOR_WEEKLY, COLOR_MUTED, COLOR_INFO,
  COMPONENTS_V2_FLAG, EPHEMERAL_FLAG,
  BUMP_COOLDOWN_MS,
  LOTTERY_SEED, DEFAULT_LOTTERY_MIN_ENTRY,
  HUNT_TIER_ANIMALS, HUNT_MYTIC_UNICODE, HUNT_TIER_ALIASES,
  HUNT_BOUNTY_PRIZE, HUNT_PING_ROLE_ID, HUNT_EVENT_TIERS, HUNT_ALIASES,
  DEFAULT_DIVIDERS, IGNORE_CATEGORIES,
  ECON_COWONCY_PER_COIN, ECON_CONVERSION_BLOCK, ECON_DEFAULT_MIN_INTERVAL, ECON_DEFAULT_MAX_INTERVAL,
  DROP_PING_ROLE_ID,
  ECON_RARITY_ORDER, ECON_RARITY_META, ECON_ACTIVITY_ORDER, ECON_DEFAULT_SOURCES,
};
