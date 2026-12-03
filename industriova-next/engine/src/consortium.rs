//! Local authority for memberships, immutable contract terms, and settled freight.
use crate::{
    actions::money,
    catalog::catalog,
    contracts::{capacity, ContractTerms, GROUP},
    model::{Game, EPSILON},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

type Amounts = BTreeMap<String, f64>;
const REQUEST_LIFETIME: u64 = 43_200;
const CAPACITY_LIFETIME: u64 = 86_400;

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Policy {
    #[default]
    Open,
    Application,
    InviteOnly,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Chairman,
    BoardMember,
    #[default]
    Member,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Identity {
    pub id: String,
    pub name: String,
    pub level: u32,
}

#[derive(Serialize)]
pub struct InvitationPreview {
    identity: Identity,
    eligible: bool,
    reason: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Member {
    pub identity: Identity,
    pub role: Role,
    pub joined_at: u64,
    pub lifetime: f64,
    pub observed_at: Option<u64>,
    pub rates: Amounts,
    pub prices: Amounts,
}

impl Member {
    fn new(identity: Identity, role: Role, now: u64) -> Self {
        Self {
            identity,
            role,
            joined_at: now,
            lifetime: 0.,
            observed_at: None,
            rates: Amounts::new(),
            prices: Amounts::new(),
        }
    }
    fn fresh(&self, now: u64) -> bool {
        self.observed_at
            .is_some_and(|seen| now.saturating_sub(seen) <= CAPACITY_LIFETIME)
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Request {
    pub identity: Identity,
    pub created_at: u64,
    pub invited_by: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    #[default]
    Available,
    Active,
    Completed,
    Expired,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Reward {
    pub cash: f64,
    pub xp: f64,
    pub rp: u32,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Deal {
    pub id: u64,
    pub status: Status,
    pub created_at: u64,
    pub expires: u64,
    pub started_at: Option<u64>,
    pub completed_at: Option<u64>,
    pub rates: Amounts,
    pub member_rates: BTreeMap<String, Amounts>,
    pub quoted_level: u32,
    pub unit_prices: Amounts,
    pub member_prices: BTreeMap<String, Amounts>,
    pub requirements: Amounts,
    pub delivered: Amounts,
    pub contributions: BTreeMap<String, Amounts>,
    pub eligible: BTreeSet<String>,
    pub forfeited: BTreeSet<String>,
    pub minimum_shares: Amounts,
    pub pool: Reward,
    pub group_xp: f64,
    pub receipts: BTreeMap<String, Reward>,
    #[serde(default)]
    pub legacy_rewards: bool,
}

impl Deal {
    pub fn needed(&self, resource: &str) -> f64 {
        (self.requirements.get(resource).copied().unwrap_or_default()
            - self.delivered.get(resource).copied().unwrap_or_default())
        .max(0.)
    }

    fn ceiling(&self, resource: &str) -> f64 {
        let base = self.unit_prices[resource];
        self.member_prices
            .values()
            .filter_map(|prices| prices.get(resource).copied())
            .fold(base, f64::max)
    }

    fn reward(&self, company: &str) -> Reward {
        if self.legacy_rewards {
            return self.pool.clone();
        }
        let contribution = &self.contributions[company];
        let total = weighted(&self.requirements, |id| self.unit_prices[id]);
        let share = (weighted(contribution, |id| self.unit_prices[id]) / total).clamp(0., 1.);
        let cash_total = weighted(&self.requirements, |id| self.ceiling(id));
        let cash_share = (weighted(contribution, |id| {
            self.member_prices
                .get(company)
                .and_then(|prices| prices.get(id))
                .copied()
                .unwrap_or(self.unit_prices[id])
        }) / cash_total)
            .clamp(0., 1.);
        let minimum = self
            .minimum_shares
            .get(company)
            .copied()
            .unwrap_or(1. / self.eligible.len().max(1) as f64);
        Reward {
            cash: ((self.pool.cash * 100. + 1e-7) * cash_share).floor() / 100.,
            xp: (self.pool.xp * 100. * share).floor() / 100.,
            rp: if share + 1e-12 >= minimum {
                self.pool.rp
            } else {
                0
            },
        }
    }

    fn quote(&self, kind: &str, products: &[String]) -> Result<ContractTerms, String> {
        let rule = GROUP
            .iter()
            .find(|rule| rule.id == kind)
            .ok_or("Unknown Consortium contract.")?;
        if self.status != Status::Available {
            return Err("This Consortium contract is not available.".into());
        }
        if products.len() != rule.slots
            || products.iter().collect::<BTreeSet<_>>().len() != rule.slots
        {
            return Err(format!("Select {} distinct products.", rule.slots));
        }
        if products.iter().any(|id| !self.rates.contains_key(id)) {
            return Err("Selected product is unavailable to the Consortium.".into());
        }
        let value = rule.minutes
            / products
                .iter()
                .map(|id| 1. / (self.rates[id] * self.unit_prices[id]))
                .sum::<f64>();
        let requirements = products
            .iter()
            .map(|id| (id.clone(), (value / self.unit_prices[id]).floor().max(1.)))
            .collect();
        let work = work_value(&requirements);
        Ok(ContractTerms {
            cash: money(weighted(&requirements, |id| self.ceiling(id)) * (1. + rule.cash_bonus)),
            xp: money(
                20. * work.max(1.).sqrt()
                    * (1. + (self.quoted_level as f64).ln_1p() / 4.)
                    * rule.xp_scale,
            ),
            rp: rule.rp,
            requirements,
            offer_id: Some(self.id),
            group_xp: Some(money(if kind == "daily" {
                400. + work
            } else {
                1750. + work
            })),
        })
    }

    fn start(&mut self, terms: ContractTerms, members: &BTreeMap<String, Member>, now: u64) {
        let total = weighted(&terms.requirements, |id| self.unit_prices[id]);
        let shares: Amounts = members
            .keys()
            .map(|company| {
                (
                    company.clone(),
                    weighted(&terms.requirements, |id| {
                        let rate = self
                            .member_rates
                            .get(company)
                            .and_then(|rates| rates.get(id))
                            .copied()
                            .unwrap_or(0.);
                        self.unit_prices[id] * rate / self.rates[id]
                    }) / total,
                )
            })
            .collect();
        let smallest = shares
            .values()
            .copied()
            .filter(|share| *share > 0.)
            .reduce(f64::min)
            .unwrap_or(1.);
        self.minimum_shares = shares
            .into_iter()
            .map(|(id, share)| (id, 0.5 * if share > 0. { share } else { smallest }))
            .collect();
        self.requirements = terms.requirements;
        self.member_prices
            .values_mut()
            .for_each(|prices| prices.retain(|id, _| self.requirements.contains_key(id)));
        self.pool = Reward {
            cash: terms.cash,
            xp: terms.xp,
            rp: terms.rp,
        };
        self.group_xp = terms.group_xp.unwrap_or_default();
        self.eligible = members.keys().cloned().collect();
        self.started_at = Some(now);
        self.status = Status::Active;
    }
}

fn weighted(amounts: &Amounts, multiplier: impl Fn(&str) -> f64) -> f64 {
    amounts
        .iter()
        .map(|(id, amount)| amount * multiplier(id))
        .sum()
}

pub fn work_value(requirements: &Amounts) -> f64 {
    let data = catalog();
    weighted(requirements, |id| {
        data.recipes
            .values()
            .find(|recipe| recipe.output == id)
            .map_or(1., |r| r.value)
    })
}

#[derive(Clone, Deserialize, Serialize)]
pub struct GroupEvent {
    pub event: String,
    pub label: String,
    pub at: u64,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Consortium {
    pub id: String,
    pub name: String,
    pub policy: Policy,
    pub minimum_level: u32,
    pub created_at: u64,
    pub xp: f64,
    pub members: BTreeMap<String, Member>,
    pub applications: BTreeMap<String, Request>,
    pub invitations: BTreeMap<String, Request>,
    pub deals: BTreeMap<String, Deal>,
    pub history: VecDeque<(String, Deal)>,
    pub activity: VecDeque<GroupEvent>,
}

impl Consortium {
    pub fn level(&self) -> u32 {
        consortium_level(self.xp)
    }
    pub fn member_capacity(&self) -> usize {
        member_capacity(self.level())
    }
    pub fn level_progress(&self) -> (f64, f64, Option<(u32, usize)>) {
        let level = self.level();
        let completed = f64::from(level - 1);
        let floor = completed * (1000. + 125. * (completed - 1.));
        let next = [5, 10, 15, 20, 30, 40]
            .into_iter()
            .find(|milestone| *milestone > level)
            .map(|milestone| (milestone, member_capacity(milestone)));
        ((self.xp - floor).max(0.), 1000. + completed * 250., next)
    }
    fn note(&mut self, event: &str, label: String, now: u64) {
        self.activity.push_front(GroupEvent {
            event: event.into(),
            label,
            at: now,
        });
        self.activity.truncate(100);
    }
    fn management(&self, actor: &str) -> Result<(), String> {
        if self
            .members
            .get(actor)
            .is_some_and(|m| m.role != Role::Member)
        {
            Ok(())
        } else {
            Err("Consortium management permission required.".into())
        }
    }
    fn chairman(&self, actor: &str) -> Result<(), String> {
        if self
            .members
            .get(actor)
            .is_some_and(|m| m.role == Role::Chairman)
        {
            Ok(())
        } else {
            Err("Chairman permission required.".into())
        }
    }
    fn can_join(&self, who: &Identity) -> Result<(), String> {
        if who.level < self.minimum_level {
            return Err("Minimum company level not met.".into());
        }
        if self.members.len() >= self.member_capacity() {
            return Err("Consortium is full.".into());
        }
        Ok(())
    }
    fn remove(&mut self, member: &str, now: u64, reason: &str) -> Result<(), String> {
        let target = self
            .members
            .get(member)
            .ok_or("Company is not a Consortium member.")?;
        if target.role == Role::Chairman {
            return Err("Chairman must transfer leadership or disband first.".into());
        }
        let name = target.identity.name.clone();
        self.members.remove(member);
        for deal in self
            .deals
            .values_mut()
            .filter(|deal| deal.status == Status::Active)
        {
            deal.forfeited.insert(member.into());
        }
        self.note("membership", format!("{name} {reason}"), now);
        Ok(())
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Network {
    #[serde(default)]
    pub groups: BTreeMap<String, Consortium>,
    #[serde(default)]
    pub identities: BTreeMap<String, Identity>,
    #[serde(default)]
    pub next_group: u64,
    #[serde(default)]
    pub next_deal: u64,
    #[serde(default)]
    pub pending: BTreeMap<String, Vec<(String, Reward)>>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "operation", rename_all = "snake_case")]
pub enum Command {
    Create {
        name: String,
        policy: Policy,
        minimum_level: u32,
    },
    Join {
        group: String,
    },
    Apply {
        group: String,
    },
    Invite {
        group: String,
        query: String,
    },
    ApplicationDecision {
        group: String,
        company: String,
        accept: bool,
    },
    DeclineInvitation {
        group: String,
    },
    Leave {
        group: String,
    },
    Remove {
        group: String,
        company: String,
    },
    ChangeRole {
        group: String,
        company: String,
        role: Role,
    },
    Transfer {
        group: String,
        company: String,
    },
    Settings {
        group: String,
        policy: Policy,
        minimum_level: u32,
    },
    Disband {
        group: String,
    },
    Renew {
        group: String,
        kind: String,
    },
}

impl Network {
    pub fn membership(&self, company: &str) -> Option<&Consortium> {
        self.groups
            .values()
            .find(|group| group.members.contains_key(company))
    }
    fn group(&self, id: &str) -> Result<&Consortium, String> {
        self.groups
            .get(id)
            .ok_or_else(|| "Unknown Consortium.".into())
    }
    fn group_mut(&mut self, id: &str) -> Result<&mut Consortium, String> {
        self.groups
            .get_mut(id)
            .ok_or_else(|| "Unknown Consortium.".into())
    }

    pub fn expire(&mut self, now: u64) {
        for group in self.groups.values_mut() {
            group
                .applications
                .retain(|_, request| now.saturating_sub(request.created_at) < REQUEST_LIFETIME);
            group
                .invitations
                .retain(|_, request| now.saturating_sub(request.created_at) < REQUEST_LIFETIME);
            let mut expired = Vec::new();
            for (kind, deal) in &mut group.deals {
                if matches!(deal.status, Status::Available | Status::Active) && now >= deal.expires
                {
                    deal.status = Status::Expired;
                    expired.push(kind.clone());
                }
            }
            for kind in expired {
                group.note("contract_expired", format!("{kind} contract expired"), now);
            }
        }
    }

    fn clear_requests(&mut self, company: &str) {
        for group in self.groups.values_mut() {
            group.applications.remove(company);
            group.invitations.remove(company);
        }
    }

    fn join(&mut self, group: &str, identity: Identity, now: u64) -> Result<(), String> {
        if self.membership(&identity.id).is_some() {
            return Err("Company already belongs to a Consortium.".into());
        }
        let target = self.group_mut(group)?;
        target.can_join(&identity)?;
        target.members.insert(
            identity.id.clone(),
            Member::new(identity.clone(), Role::Member, now),
        );
        target.note("member_joined", format!("{} joined", identity.name), now);
        self.clear_requests(&identity.id);
        Ok(())
    }

    fn resolve(&self, query: &str) -> Result<Identity, String> {
        let query = query.trim().to_lowercase();
        let mut matches = self.identities.values().filter(|identity| {
            identity.id.to_lowercase() == query || identity.name.to_lowercase() == query
        });
        let identity = matches
            .next()
            .filter(|_| matches.next().is_none())
            .ok_or("Company not found or ambiguous in the local directory.")?;
        Ok(identity.clone())
    }

    fn request_available(
        &self,
        group: &str,
        identity: &Identity,
        invitations: bool,
    ) -> Result<bool, String> {
        let target = self.group(group)?;
        let pending = if invitations {
            &target.invitations
        } else {
            &target.applications
        };
        if self.membership(&identity.id).is_some() {
            return Err("Company already belongs to a Consortium.".into());
        }
        target.can_join(identity)?;
        if pending.contains_key(&identity.id) {
            return Ok(false);
        }
        let count = self
            .groups
            .values()
            .filter(|group| {
                if invitations {
                    group.invitations.contains_key(&identity.id)
                } else {
                    group.applications.contains_key(&identity.id)
                }
            })
            .count();
        if pending.len() >= 3 || count >= 3 {
            return Err("At most three pending requests of this type are allowed.".into());
        }
        Ok(true)
    }

    fn request(
        &mut self,
        group: &str,
        identity: Identity,
        invited_by: Option<String>,
        now: u64,
    ) -> Result<(), String> {
        let invitations = invited_by.is_some();
        if !self.request_available(group, &identity, invitations)? {
            return Ok(());
        }
        let target = self.group_mut(group)?;
        let pending = if invitations {
            &mut target.invitations
        } else {
            &mut target.applications
        };
        pending.insert(
            identity.id.clone(),
            Request {
                identity,
                created_at: now,
                invited_by,
            },
        );
        Ok(())
    }

    pub fn invitation_preview(
        &self,
        actor: &str,
        group: &str,
        query: &str,
    ) -> Result<InvitationPreview, String> {
        self.group(group)?.management(actor)?;
        let identity = self.resolve(query)?;
        let (eligible, reason) = match self.request_available(group, &identity, true) {
            Ok(true) => (true, "Eligible for invitation".into()),
            Ok(false) => (false, "Invitation already pending".into()),
            Err(reason) => (false, reason),
        };
        Ok(InvitationPreview {
            identity,
            eligible,
            reason,
        })
    }

    pub fn command(&mut self, actor: Identity, action: Command, now: u64) -> Result<(), String> {
        self.identities.insert(actor.id.clone(), actor.clone());
        self.expire(now);
        let id = actor.id.as_str();
        match action {
            Command::Create {
                name,
                policy,
                minimum_level,
            } => {
                if self.membership(id).is_some() {
                    return Err("Company already belongs to a Consortium.".into());
                }
                let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
                if !(3..=40).contains(&name.len())
                    || !name.as_bytes()[0].is_ascii_alphanumeric()
                    || !name
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || " '&.-".contains(c))
                {
                    return Err("Enter a Consortium name of 3–40 characters.".into());
                }
                if self
                    .groups
                    .values()
                    .any(|group| group.name.eq_ignore_ascii_case(&name))
                {
                    return Err("Consortium name is already in use.".into());
                }
                if minimum_level == 0 {
                    return Err("Minimum company level must be positive.".into());
                }
                self.next_group += 1;
                let group_id = format!("consortium-{}", self.next_group);
                let mut group = Consortium {
                    id: group_id.clone(),
                    name,
                    policy,
                    minimum_level,
                    created_at: now,
                    xp: 0.,
                    members: [(
                        id.to_string(),
                        Member::new(actor.clone(), Role::Chairman, now),
                    )]
                    .into(),
                    applications: Default::default(),
                    invitations: Default::default(),
                    deals: Default::default(),
                    history: VecDeque::new(),
                    activity: VecDeque::new(),
                };
                group.note("created", format!("{} established", group.name), now);
                self.groups.insert(group_id, group);
                self.clear_requests(id);
            }
            Command::Join { group } => {
                let target = self.group(&group)?;
                match target.policy {
                    Policy::Application => {
                        return Err("This Consortium requires an application.".into())
                    }
                    Policy::InviteOnly if !target.invitations.contains_key(id) => {
                        return Err("This Consortium requires an invitation.".into())
                    }
                    _ => {}
                }
                self.join(&group, actor, now)?;
            }
            Command::Apply { group } => {
                if self.group(&group)?.policy != Policy::Application {
                    return Err("Consortium does not accept applications.".into());
                }
                self.request(&group, actor, None, now)?;
            }
            Command::Invite { group, query } => {
                self.group(&group)?.management(id)?;
                self.request(&group, self.resolve(&query)?, Some(actor.id), now)?;
            }
            Command::ApplicationDecision {
                group,
                company,
                accept,
            } => {
                let target = self.group(&group)?;
                target.management(id)?;
                let request = target
                    .applications
                    .get(&company)
                    .ok_or("Unknown Consortium application.")?;
                if accept {
                    self.join(&group, request.identity.clone(), now)?;
                } else {
                    self.group_mut(&group)?.applications.remove(&company);
                }
            }
            Command::DeclineInvitation { group } => {
                self.group_mut(&group)?
                    .invitations
                    .remove(id)
                    .ok_or("Unknown Consortium invitation.")?;
            }
            Command::Leave { group } => self.group_mut(&group)?.remove(id, now, "left")?,
            Command::Remove { group, company } => {
                let target = self.group_mut(&group)?;
                target.chairman(id)?;
                target.remove(&company, now, "removed")?;
            }
            Command::ChangeRole {
                group,
                company,
                role,
            } => {
                let target = self.group_mut(&group)?;
                target.chairman(id)?;
                let member = target
                    .members
                    .get_mut(&company)
                    .ok_or("Unknown Consortium member.")?;
                if member.role == Role::Chairman || role == Role::Chairman {
                    return Err("Use leadership transfer for the Chairman.".into());
                }
                member.role = role;
                let name = member.identity.name.clone();
                target.note("role_changed", format!("{name} · {role:?}"), now);
            }
            Command::Transfer { group, company } => {
                let target = self.group_mut(&group)?;
                target.chairman(id)?;
                if company != id {
                    let successor = target
                        .members
                        .get_mut(&company)
                        .ok_or("Unknown Consortium member.")?;
                    successor.role = Role::Chairman;
                    let name = successor.identity.name.clone();
                    target.members.get_mut(id).unwrap().role = Role::BoardMember;
                    target.note("role_changed", format!("{name} appointed Chairman"), now);
                }
            }
            Command::Settings {
                group,
                policy,
                minimum_level,
            } => {
                let target = self.group_mut(&group)?;
                target.chairman(id)?;
                if minimum_level == 0 {
                    return Err("Minimum company level must be positive.".into());
                }
                target.policy = policy;
                target.minimum_level = minimum_level;
            }
            Command::Disband { group } => {
                self.group(&group)?.chairman(id)?;
                self.groups.remove(&group);
            }
            Command::Renew { group, kind } => {
                let target = self.group(&group)?;
                target.management(id)?;
                if !GROUP.iter().any(|rule| rule.id == kind) {
                    return Err("Unknown Consortium contract.".into());
                }
                if target
                    .deals
                    .get(&kind)
                    .is_some_and(|deal| deal.status == Status::Active)
                {
                    return Err("An active Consortium contract cannot be replaced.".into());
                }
                self.refresh_offers(&group, actor.level, now, Some(&kind));
            }
        }
        Ok(())
    }

    fn refresh_offers(&mut self, group_id: &str, level: u32, now: u64, renew: Option<&str>) {
        let group = self.groups.get_mut(group_id).expect("existing Consortium");
        let member_rates: BTreeMap<_, _> = group
            .members
            .iter()
            .filter(|(_, m)| m.fresh(now))
            .map(|(id, m)| (id.clone(), m.rates.clone()))
            .collect();
        let member_prices: BTreeMap<_, _> = group
            .members
            .iter()
            .filter(|(_, m)| m.fresh(now))
            .map(|(id, m)| (id.clone(), m.prices.clone()))
            .collect();
        let mut rates = Amounts::new();
        for rates_by_member in member_rates.values() {
            for (id, rate) in rates_by_member {
                if rate.is_finite() && *rate > 0. && catalog().resources.contains_key(id) {
                    *rates.entry(id.clone()).or_default() += rate;
                }
            }
        }
        for kind in ["daily", "weekly"] {
            let replace = match group.deals.get(kind) {
                None => true,
                Some(deal) if deal.status == Status::Available => {
                    deal.member_rates != member_rates
                        || deal.member_prices != member_prices
                        || deal.quoted_level != level
                }
                Some(deal) => renew == Some(kind) && deal.status != Status::Active,
            };
            if !replace {
                continue;
            }
            self.next_deal += 1;
            let new = Deal {
                id: self.next_deal,
                status: Status::Available,
                created_at: now,
                expires: now + if kind == "daily" { 86_400 } else { 604_800 },
                started_at: None,
                completed_at: None,
                rates: rates.clone(),
                member_rates: member_rates.clone(),
                quoted_level: level,
                unit_prices: rates
                    .keys()
                    .map(|id| (id.clone(), catalog().resources[id].price))
                    .collect(),
                member_prices: member_prices.clone(),
                requirements: Default::default(),
                delivered: Default::default(),
                contributions: Default::default(),
                eligible: Default::default(),
                forfeited: Default::default(),
                minimum_shares: Default::default(),
                pool: Reward::default(),
                group_xp: 0.,
                receipts: Default::default(),
                legacy_rewards: false,
            };
            if let Some(old) = group.deals.insert(kind.into(), new) {
                if old.status != Status::Available {
                    group.history.push_front((kind.into(), old));
                    group.history.truncate(40);
                }
            }
        }
    }

    fn receive(
        &mut self,
        company: &str,
        target: u64,
        resource: &str,
        quantity: f64,
        now: u64,
    ) -> f64 {
        let Some(group) = self
            .groups
            .values_mut()
            .find(|group| group.members.contains_key(company))
        else {
            return 0.;
        };
        let Some((kind, deal)) = group.deals.iter_mut().find(|(_, deal)| {
            deal.id == target && deal.status == Status::Active && now < deal.expires
        }) else {
            return 0.;
        };
        let accepted = quantity.min(deal.needed(resource));
        if accepted <= EPSILON {
            return 0.;
        }
        *deal.delivered.entry(resource.into()).or_default() += accepted;
        *deal
            .contributions
            .entry(company.into())
            .or_default()
            .entry(resource.into())
            .or_default() += accepted;
        let member = group.members.get_mut(company).unwrap();
        member.lifetime += accepted;
        let event = format!("contribution:{kind}:{company}");
        let label = format!("{} contributed · {kind}", member.identity.name);
        let kind = kind.clone();
        let mut completed = false;
        let old_level = consortium_level(group.xp);
        if deal
            .requirements
            .keys()
            .all(|id| deal.needed(id) <= EPSILON)
        {
            completed = true;
            deal.status = Status::Completed;
            deal.completed_at = Some(now);
            for id in &deal.eligible {
                if !deal.forfeited.contains(id)
                    && group.members.contains_key(id)
                    && deal.contributions.contains_key(id)
                {
                    let reward = deal.reward(id);
                    deal.receipts.insert(id.clone(), reward.clone());
                    self.pending
                        .entry(id.clone())
                        .or_default()
                        .push((kind.clone(), reward));
                }
            }
            group.xp += deal.group_xp;
        }
        if let Some(previous) = group.activity.front_mut().filter(|row| row.event == event) {
            previous.label = label;
            previous.at = now;
        } else {
            group.note(&event, label, now);
        }
        if completed {
            group.note(
                "contract_completed",
                format!("{kind} contract complete"),
                now,
            );
            if group.level() > old_level {
                group.note(
                    "level_up",
                    format!("Consortium level {}", group.level()),
                    now,
                );
            }
            let previous = member_capacity(old_level);
            if group.member_capacity() > previous {
                group.note(
                    "capacity_milestone",
                    format!("Member capacity {previous} → {}", group.member_capacity()),
                    now,
                );
            }
        }
        accepted
    }
}

fn consortium_level(xp: f64) -> u32 {
    // Invert the arithmetic-series XP floor without iterating over levels.
    let level = ((-875. + (875_f64.powi(2) + 500. * xp.max(0.)).sqrt()) / 250.).floor() as u32 + 1;
    level
}

fn member_capacity(level: u32) -> usize {
    match level {
        40.. => 50,
        30.. => 40,
        20.. => 30,
        15.. => 25,
        10.. => 20,
        5.. => 15,
        _ => 10,
    }
}

impl Game {
    pub fn identity(&self) -> Identity {
        Identity {
            id: self.company_id.clone(),
            name: self.company_name.clone(),
            level: self.level,
        }
    }

    pub fn refresh_consortium(&mut self, now: u64) {
        self.consortium.expire(now);
        let identity = self.identity();
        self.consortium
            .identities
            .insert(identity.id.clone(), identity.clone());
        let Some(group_id) = self
            .consortium
            .membership(&identity.id)
            .map(|group| group.id.clone())
        else {
            return;
        };
        let rates = capacity(self);
        let prices = catalog()
            .resources
            .keys()
            .map(|id| (id.clone(), self.sale_price(id)))
            .collect();
        let member = self
            .consortium
            .groups
            .get_mut(&group_id)
            .unwrap()
            .members
            .get_mut(&identity.id)
            .unwrap();
        member.identity = identity;
        member.observed_at = Some(now);
        member.rates = rates;
        member.prices = prices;
        self.consortium
            .refresh_offers(&group_id, self.level, now, None);
    }

    pub fn consortium_command(&mut self, action: Command, now: u64) -> Result<(), String> {
        if matches!(action, Command::Renew { .. }) {
            self.refresh_consortium(now);
        }
        self.consortium.command(self.identity(), action, now)?;
        self.refresh_consortium(now);
        Ok(())
    }

    pub fn consortium_quote(
        &self,
        kind: &str,
        products: &[String],
        now: u64,
    ) -> Result<ContractTerms, String> {
        let group = self
            .consortium
            .membership(&self.company_id)
            .ok_or("Join a Consortium first.")?;
        group.management(&self.company_id)?;
        let deal = group
            .deals
            .get(kind)
            .ok_or("Unknown Consortium contract.")?;
        if now >= deal.expires {
            return Err("Consortium offer expired. Renew it before starting.".into());
        }
        deal.quote(kind, products)
    }

    pub fn start_consortium(
        &mut self,
        kind: &str,
        products: &[String],
        expected: Option<ContractTerms>,
        now: u64,
    ) -> Result<(), String> {
        let terms = self.consortium_quote(kind, products, now)?;
        if expected.is_some_and(|quote| quote != terms) {
            return Err("Consortium offer changed. Review the new quote.".into());
        }
        let group_id = self
            .consortium
            .membership(&self.company_id)
            .unwrap()
            .id
            .clone();
        let group = self.consortium.groups.get_mut(&group_id).unwrap();
        group
            .deals
            .get_mut(kind)
            .unwrap()
            .start(terms, &group.members, now);
        group.note("contract_started", format!("{kind} contract started"), now);
        Ok(())
    }

    pub fn consortium_cargo(&self, resource: &str, capacity: f64) -> BTreeMap<u64, f64> {
        let Some(group) = self.consortium.membership(&self.company_id) else {
            return BTreeMap::new();
        };
        for kind in ["daily", "weekly"] {
            let Some(deal) = group
                .deals
                .get(kind)
                .filter(|deal| deal.status == Status::Active)
            else {
                continue;
            };
            let pending: f64 = self
                .shipments
                .iter()
                .filter(|ship| {
                    ship.route.destination == crate::model::Destination::Consortium
                        && ship.route.resource == resource
                })
                .filter_map(|ship| ship.allocations.get(&deal.id))
                .sum();
            let quantity = (deal.needed(resource) - pending).min(capacity);
            if quantity > EPSILON {
                return [(deal.id, quantity)].into();
            }
        }
        BTreeMap::new()
    }

    pub fn receive_consortium(
        &mut self,
        target: u64,
        resource: &str,
        quantity: f64,
        now: u64,
    ) -> f64 {
        let accepted = self
            .consortium
            .receive(&self.company_id, target, resource, quantity, now);
        self.claim_consortium_rewards();
        accepted
    }

    pub fn claim_consortium_rewards(&mut self) {
        for (kind, reward) in self
            .consortium
            .pending
            .remove(&self.company_id)
            .unwrap_or_default()
        {
            self.cash += reward.cash;
            self.earnings += reward.cash;
            self.research_earned += reward.rp;
            self.award_xp(&format!("consortium_{kind}"), reward.xp);
            self.note_amount(
                "consortium",
                format!("{kind} contract reward · ${:.2}", reward.cash),
                format!("{kind} consortium contract reward"),
                reward.cash,
                None,
            );
        }
    }
}
