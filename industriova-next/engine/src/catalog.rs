use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::OnceLock};

#[derive(Serialize, Deserialize)]
pub struct Catalog {
    pub cards: BTreeMap<String, CardDefinition>,
    pub recipes: BTreeMap<String, Recipe>,
    pub resources: BTreeMap<String, Resource>,
    pub warehouse: f64,
    pub families: Vec<ResourceFamily>,
    pub trees: BTreeMap<String, ResearchTree>,
    pub research: BTreeMap<String, ResearchNode>,
    pub domains: BTreeMap<String, String>,
    pub specializations: BTreeMap<String, Specialization>,
}

#[derive(Serialize, Deserialize)]
pub struct CardDefinition {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub asset: String,
    pub family: Option<String>,
    pub price: f64,
    pub base_price: f64,
    pub base_output: Option<f64>,
    pub base_power: Option<f64>,
    pub mk2_quote: f64,
    pub recipes: Vec<String>,
    pub power: Option<f64>,
    pub fuel: Option<String>,
    pub fuel_per_minute: Option<f64>,
    pub freight_capacity: Option<f64>,
    pub transit: Option<f64>,
}

#[derive(Serialize, Deserialize)]
pub struct Recipe {
    pub id: String,
    pub machine: String,
    pub name: String,
    pub output: String,
    pub stage: String,
    pub inputs: BTreeMap<String, f64>,
    pub amount: f64,
    pub seconds: f64,
    pub power: f64,
    pub value: f64,
}

#[derive(Serialize, Deserialize)]
pub struct Resource {
    pub id: String,
    pub name: String,
    pub category: String,
    pub asset: String,
    pub price: f64,
}

#[derive(Serialize, Deserialize)]
pub struct ResourceFamily {
    pub id: String,
    pub name: String,
    pub resources: Vec<String>,
}

#[derive(Serialize, Deserialize)]
pub struct ResearchTree {
    pub id: String,
    pub name: String,
    pub family: String,
    pub icon_resource: String,
    pub order: i64,
}

#[derive(Serialize, Deserialize)]
pub struct ResearchNode {
    pub id: String,
    pub tree_id: String,
    pub name: String,
    pub description: String,
    pub node_type: String,
    pub cost: u32,
    pub prerequisites: Vec<String>,
    pub effect_type: String,
    pub effect_scope: String,
    pub effect_target: String,
    pub effect_value: f64,
    pub bonus_label: String,
    pub row: i32,
    pub position: i32,
}

#[derive(Serialize, Deserialize)]
pub struct Specialization {
    pub id: String,
    pub tree_id: String,
    pub major_node_id: String,
    pub cost: u32,
    pub value_bonus: f64,
}

pub fn catalog() -> &'static Catalog {
    static DATA: OnceLock<Catalog> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("../data/catalog.json"))
            .expect("bundled Industriova catalog must be valid")
    })
}
