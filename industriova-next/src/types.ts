export type Board = "resources" | "factory" | "energy" | "freight";
export type Destination = "market" | "contract" | "consortium";
export type Tab = Board | "supply" | "inventory" | "contracts" | "consortium" | "research" | "leaderboard";

export interface CardDefinition {
  id: string; name: string; kind: "machine" | "energy" | "freight"; asset: string;
  family: string | null; price: number; recipes: string[]; power: number | null;
  base_output: number | null; base_power: number | null;
  fuel: string | null; fuel_per_minute: number | null; freight_capacity: number | null; transit: number | null;
}
export interface Recipe {
  id: string; machine: string; name: string; output: string; stage: string; inputs: Record<string, number>;
  amount: number; seconds: number; power: number; value: number;
}
export interface Resource { id: string; name: string; asset: string; category: string; price: number }
export interface ResearchTree { id: string; name: string; family: string; icon_resource: string; order: number }
export interface ResearchNode {
  id: string; tree_id: string; name: string; description: string; node_type: string; cost: number;
  prerequisites: string[]; bonus_label: string; effect_value: number; row: number; position: number;
}
export interface Specialization { id: string; tree_id: string; major_node_id: string; cost: number; value_bonus: number }
export interface Catalog {
  cards: Record<string, CardDefinition>; recipes: Record<string, Recipe>; resources: Record<string, Resource>;
  trees: Record<string, ResearchTree>; research: Record<string, ResearchNode>; domains: Record<string, string>;
  specializations: Record<string, Specialization>;
}
export interface Route { resource: string; destination: Destination }
export type MachineTemplate = Pick<Card, "definition" | "recipe" | "route" | "paused">;
export interface Card {
  id: string; definition: string; mk: number; rarity: string; bonus: number; paid: number; investment: number;
  recipe: string | null; route: Route | null; paused: boolean; progress: number; status: string;
}
export interface Line { paused: boolean; slots: (string | null)[] }
export interface Facility { id: string; name: string; board: Board; family: string; tier: number; paused: boolean; lines: Line[] }
export interface Address { facility: string; line: number; slot: number }
export interface DragSource { at: Address; card: string }
export interface Shipment { id: number; card: string; facility: string; route: Route; quantity: number; started: number; due: number }
export interface Contract {
  id: number; requirements: Record<string, number>; delivered: Record<string, number>; cash: number; xp: number;
  rp: number; group_xp: number; period: number; expires: number | null;
}
export interface ContractKind { id: string; slots: number; minutes: number; cash_bonus: number; xp_scale: number; rp: number }
export type ContractTerms = Pick<Contract, "requirements" | "cash" | "xp" | "rp"> & { offer_id: number | null; group_xp: number | null };
export interface ContractBook {
  active: Record<string, Contract>; priorities: Record<string, number>; last: Record<string, string>;
  repeat: string[]; finished_periods: Record<string, number>; completed: number;
}
export type JoinPolicy = "open" | "application" | "invite_only";
export type MemberRole = "chairman" | "board_member" | "member";
export interface Identity { id: string; name: string; level: number }
export interface InvitationPreview { identity: Identity; eligible: boolean; reason: string }
export interface ConsortiumLevel {
  level: number; member_capacity: number; current_xp: number; required_xp: number; next_capacity: [number, number] | null;
}
export interface Membership { identity: Identity; role: MemberRole; joined_at: number; lifetime: number }
export interface GroupRequest { identity: Identity; created_at: number; invited_by: string | null }
export interface GroupReward { cash: number; xp: number; rp: number }
export interface GroupDeal {
  id: number; status: "available" | "active" | "completed" | "expired"; expires: number;
  started_at: number | null; legacy_rewards: boolean;
  rates: Record<string, number>; requirements: Record<string, number>; delivered: Record<string, number>;
  contributions: Record<string, Record<string, number>>; eligible: string[]; forfeited: string[];
  pool: GroupReward; group_xp: number; receipts: Record<string, GroupReward>;
}
export interface Consortium {
  id: string; name: string; policy: JoinPolicy; minimum_level: number; xp: number;
  members: Record<string, Membership>; applications: Record<string, GroupRequest>; invitations: Record<string, GroupRequest>;
  deals: Record<string, GroupDeal>; history: [string, GroupDeal][]; activity: { event: string; label: string; at: number }[];
}
export interface ConsortiumNetwork { groups: Record<string, Consortium>; identities: Record<string, Identity> }
export type ConsortiumCommand =
  | { operation: "create"; name: string; policy: JoinPolicy; minimum_level: number }
  | { operation: "join" | "apply" | "decline_invitation" | "leave" | "disband"; group: string }
  | { operation: "invite"; group: string; query: string }
  | { operation: "application_decision"; group: string; company: string; accept: boolean }
  | { operation: "remove" | "transfer"; group: string; company: string }
  | { operation: "change_role"; group: string; company: string; role: MemberRole }
  | { operation: "settings"; group: string; policy: JoinPolicy; minimum_level: number }
  | { operation: "renew"; group: string; kind: string };
export interface DailyOffer { definition: string; bonus: number; price: number }
export interface Activity { at: number; kind: string; message: string; serial?: number; amount?: number; label?: string; group_key?: string }
export interface CompanyMessage { message_id: string; item_ids: string[]; read: boolean }
export interface HistorySample { at: number; cash: number; stored: number; generated: number; consumed: number }
export interface ResourceFlow { produced: number; consumed: number; net: number; delivered: [number, number, number, number] }
export interface PlayerProfileData {
  name: string; level: number; title: string; source: string; consortium: string | null; role: MemberRole | null;
  earnings: number | null; lifetime_production: number | null; resource: [string, number] | null; stock: [string, number] | null;
  inventory_history: [number, number][]; inventory_history_now: number; contribution: number | null;
}
export interface GameState {
  cash: number; elapsed: number; warehouse_level: number; starter_claimed: boolean; company_name: string; company_id: string;
  level: number; xp: number; xp_sources: Record<string, number>; earnings: number; research_earned: number;
  research: string[]; specialization: Record<string, string>; stock: Record<string, number>; produced: Record<string, number>;
  facilities: Facility[]; cards: Record<string, Card>; shipments: Shipment[]; generated: number; consumed: number;
  building_order: Partial<Record<Board, string[]>>;
  delivery: { market: number; contracts: number; consortium: number }; contracts: ContractBook; consortium: ConsortiumNetwork;
  daily_purchases: Record<string, number>; activity: Activity[]; inbox: CompanyMessage[]; history: HistorySample[];
}
export interface BuildQuote { board: Board; family: string; name: string; price: number }
export interface CardPerformance {
  output: number | null; power: number | null; generation: number | null; fuel_cycle: number | null;
  freight_capacity: number | null; transit: number | null; freight_per_cycle: number | null;
}
export interface CardQuote {
  upgrade: number | null; resale: number; output: number | null; power: number | null; cycle_progress: number;
  freight_capacity: number | null; transit: number | null;
  base: CardPerformance; inputs: Record<string, number>; fuel_cycle: number | null;
  freight_per_cycle: number | null; freight_per_minute: number | null;
}
export interface Snapshot {
  state: GameState; profiles: Identity[]; consortium_levels: Record<string, ConsortiumLevel>;
  storage: number; stored: number; warehouse_quote: number; warehouse_next: number; inventory_count: number;
  inventory_limit: number; xp_target: number; title: string; available_rp: number; unlocked: string[];
  build: BuildQuote[]; facility_quotes: Record<string, { line: number | null; next_line: number; locked_lines: Record<number, number>; slots: (number | null)[]; locked_slots: Record<number, number>[]; resale: number | null; resale_with_cards: number | null }>;
  card_quotes: Record<string, CardQuote>; capacities: Record<string, number>; sale_prices: Record<string, number>;
  resource_overview: { flows: Record<string, ResourceFlow>; measuring: boolean; observing: number;
    freight_facilities: Record<string, [number, number, number, number]>;
    freight_cards: Record<string, [number, number, number, number]> };
  route_targets: Record<string, Destination[]>;
  contract_candidates: string[];
  contract_resets: [number, number];
  contract_finished: [boolean, boolean];
  contracts: ContractKind[]; group_contracts: ContractKind[]; daily_offers: DailyOffer[]; daily_card_stats: Record<string, CardPerformance>;
  supply_period: number; supply_reset_seconds: number; respec_seconds: number; save_error: string | null; now: number;
}

export type Action =
  | { type: "read_inbox"; messages: string[] }
  | { type: "build"; board: Board; family: string }
  | { type: "rename"; facility: string; name: string }
  | { type: "sell_facility"; facility: string; include_cards: boolean }
  | { type: "reorder_facilities"; board: Board; facilities: string[] }
  | { type: "expand_line"; facility: string; line?: number; expected_cost?: number }
  | { type: "pause_facility"; facility: string }
  | { type: "expand_slot"; facility: string; line: number; expected_cost?: number }
  | { type: "pause_line"; facility: string; line: number }
  | { type: "install"; at: Address; card: string }
  | { type: "install_stack"; slots: Address[]; card: string }
  | { type: "install_inventory"; at: Address; cards: string[] }
  | { type: "inventory_selection"; cards: string[]; operation: "sell" | "clear_route"; expected_total?: number }
  | { type: "uninstall"; at: Address }
  | { type: "move"; from: Address; to: Address }
  | { type: "move_selection"; sources: DragSource[]; to: Address }
  | { type: "configure"; card: string; recipe: string }
  | { type: "configure_selection"; cards: string[]; recipe: string }
  | { type: "route"; card: string; resource: string; destination: Destination }
  | { type: "assign_route"; cards: string[]; resource: string; destination: Destination }
  | { type: "clear_route" | "pause_card" | "upgrade" | "sell_card"; card: string }
  | { type: "upgrade_selection"; cards: string[] }
  | { type: "card_selection"; at: Address[]; operation: "pause" | "resume" | "return" | "sell" | "clear_route" }
  | { type: "buy"; definition: string; quantity: number }
  | { type: "buy_daily"; definition: string }
  | { type: "duplicate"; templates: MachineTemplate[]; facility: string; line: number; expected_total?: number }
  | { type: "expand_warehouse" | "respec" | "reset_company" }
  | { type: "research"; node: string }
  | { type: "specialize"; slot: string; resource: string }
  | { type: "accept_contract"; kind: string; products: string[]; repeat: boolean; expected: ContractTerms }
  | { type: "accept_consortium_contract"; kind: string; products: string[]; expected: ContractTerms }
  | { type: "cancel_contract"; kind: string }
  | { type: "contract_priority"; kind: string; priority: number }
  | { type: "contract_repeat"; repeat: boolean }
  | { type: "consortium"; command: ConsortiumCommand }
  | { type: "create_profile"; name: string }
  | { type: "switch_profile"; company: string }
  | { type: "import_v1"; path: string }
  | { type: "company_name"; name: string };

export interface GameProps {
  catalog: Catalog; snapshot: Snapshot; perform: (action: Action) => Promise<boolean>; pending: boolean;
}
