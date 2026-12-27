import { stem, words } from '../services/text.service.js';

/**
 * Conversational filler that is stripped from a question before it is matched against records.
 * Domain words (emergency, braking, pantograph, kanpur, central ...) must never be listed here.
 * Negations (not, without, except) are deliberately NOT filler: dropping them would silently invert a request.
 */
export const FILLER = new Set(`
a an the of in on at to for from by with about into onto over under between among within across via and or but
give gives show shows list lists find search get fetch display tell provide need want see view check pull bring return returns
what whats which who whom whose where when how why is are was were be been being do does did have has had having
can could will would should may might me my us we you i it its they them their this that these those there here
please kindly all any every each some many much more most least fewest highest lowest top than
face faces faced facing experience experiences experiencing experienced suffer suffering suffers related relating regarding concerning associated
issue issues problem problems trouble troubles fault faults defect defects incident incidents
record records row rows data entry entries detail details information info sheet sheets file files excel database dataset
locomotive locomotives loco locos engine engines number numbers no nos num id
class classes type types code zone zones division divisions shed sheds depot depots location locations station stations railway railways status name
frequency frequencies count counts total totals aggregate aggregated aggregation group grouped breakdown distribution summary
common frequent frequently rare rarely recurring occur occurred occurring happen happened reported account accounts accounting percentage percent share average avg recorded different distinct unique widest variety only once twice never particular
compare comparison between difference diff versus vs based belong belonging same identical pattern patterns maximum minimum two both either neither nor multiple one
month months monthly day days daily consecutive repeated within during last past previous trend increase increased compared before after date dates
investigate investigated investigation priority prioritize serious critical severe unusual unusually anomaly anomalies duplicate duplicates conflicting conflict conflicts missing blank empty overall uploaded columns column first identify
except excluding exclude without zero other than include included including only but unless
per wise order descending ascending sort sorted occurrence occurrences time times often
`.split(/\s+/).filter(Boolean));

/**
 * Fault CONCEPTS: a phrase a user may type (aliases) and the wordings a fault description/code may actually use
 * (expand). Matching is stemmed, so "braking" also finds "brake". The user's own phrase is ALWAYS tried first; these
 * expansions are added on top of it and only searched in the fault description / fault code columns. Every returned
 * row is a real record. Extend freely: it is plain data.
 */
export const FAULT_CONCEPTS = [
  { id: 'emergency-braking', label: 'emergency braking',
    aliases: ['emergency braking', 'emergency brake', 'emergency brake application', 'eb application', 'eb applied', 'emergency application'],
    expand: ['emergency brake', 'emergency braking', 'emergency brake application', 'emergency application', 'eb application', 'eb applied', 'penalty brake'] },
  { id: 'overheating', label: 'overheating',
    aliases: ['overheating', 'overheat', 'over heating', 'high temperature', 'over temperature'],
    expand: ['overheat', 'over heat', 'over temperature', 'high temperature', 'temperature high', 'excess temperature'] },
  { id: 'earth-fault', label: 'earth fault',
    aliases: ['earth fault', 'ground fault', 'earthing fault'],
    expand: ['earth fault', 'ground fault', 'earthing fault', 'earth leakage'] },
  { id: 'wheel-slip', label: 'wheel slip',
    aliases: ['wheel slip', 'wheel slide', 'wheel skid'],
    expand: ['wheel slip', 'wheel slide', 'wheel skid', 'wheelslip', 'wsp'] },
  { id: 'over-current', label: 'over current',
    aliases: ['over current', 'overcurrent', 'over load', 'overload'],
    expand: ['over current', 'overcurrent', 'over load', 'overload', 'excess current', 'high current'] },
  { id: 'low-oil-pressure', label: 'low oil pressure',
    aliases: ['low oil pressure', 'oil pressure low'],
    expand: ['low oil pressure', 'oil pressure low'] },
  { id: 'communication-failure', label: 'communication failure',
    aliases: ['communication failure', 'communication error', 'comm failure', 'network failure', 'communication fail'],
    expand: ['communication failure', 'communication fail', 'communication error', 'comm failure', 'comm fail', 'comm error', 'network failure'] },
  { id: 'brake-failure', label: 'brake failure',
    aliases: ['brake failure', 'braking failure', 'brake fail', 'braking fail'],
    expand: ['brake failure', 'brake fail', 'braking failure', 'brake not released', 'brake not release', 'brake binding'] },
  { id: 'pantograph', label: 'pantograph fault',
    aliases: ['pantograph fault', 'pantograph issue', 'pantograph problem', 'panto fault', 'pantograph not raising', 'pantograph defect'],
    expand: ['pantograph', 'panto'] },
  { id: 'traction-motor', label: 'traction motor',
    aliases: ['traction motor', 'traction motor fault', 'traction motor overheat', 'tm fault', 'tm overheat'],
    expand: ['traction motor', 'tm'] },
  { id: 'vcb-trip', label: 'VCB trip',
    aliases: ['vcb trip', 'vcb tripping', 'vcb tripped', 'circuit breaker trip'],
    expand: ['vcb trip', 'vcb tripping', 'vcb tripped', 'vacuum circuit breaker'] },
  { id: 'auxiliary-converter', label: 'auxiliary converter',
    aliases: ['auxiliary converter', 'aux converter', 'converter trip', 'converter fault'],
    expand: ['auxiliary converter', 'aux converter', 'converter trip', 'converter fail'] },
  { id: 'compressor', label: 'compressor fault',
    aliases: ['compressor fault', 'compressor failure', 'compressor fail', 'compressor trip', 'main compressor'],
    expand: ['compressor'] },
  { id: 'transformer', label: 'transformer fault',
    aliases: ['transformer fault', 'transformer oil', 'main transformer'],
    expand: ['transformer'] },
  { id: 'air-leakage', label: 'air leakage',
    aliases: ['air leakage', 'air leak', 'bp leakage', 'fp leakage'],
    expand: ['air leak', 'air leakage', 'bp leak', 'fp leak'] },
  { id: 'axle-box', label: 'axle box',
    aliases: ['hot axle', 'axle box', 'hot axle box'],
    expand: ['hot axle', 'axle box'] }
].map((c) => ({ ...c, aliasStems: c.aliases.map((a) => words(a).map(stem)), expandStems: c.expand.map((a) => words(a).map(stem)) }));
