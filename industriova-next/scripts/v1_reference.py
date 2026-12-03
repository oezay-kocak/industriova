"""Regenerate the Next comparison fixture by executing V1's Python rules."""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
from unittest.mock import patch

PROJECT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(PROJECT / "src"), str(PROJECT / "tests"), str(PROJECT)]

from consortium_freight_fixture import freight_contribute
from production_zero.core.commands import (
    AssignFreightCard, CancelFreightCardAssignment, InstallFreightCard, PurchaseProductionUnit,
)
from production_zero.core.consortium import ConsortiumService
from production_zero.core.company_xp import utc_timestamp, record_accepted_production_xp
from production_zero.core.contract_capacity import reachable_capacity
from production_zero.core.contracts import contract_reward_quote, contract_requirements_for_products, refresh_contracts
from production_zero.core.simulation import SimulationEngine
from production_zero.data.definitions import load_card_definitions, load_resource_definitions
from production_zero.persistence.sqlite_store import SQLiteSaveStore
from production_zero.ui.main_window import _create_initial_state

NOW = 1_794_986_000
PRODUCTS = ("iron_ore", "coal", "copper_ore", "zinc_ore")
TRUCK = "starter-truck-common-001"


def main() -> None:
    output = PROJECT / "industriova-next" / "engine" / "tests" / "fixtures"
    output.mkdir(parents=True, exist_ok=True)
    definitions = load_card_definitions(PROJECT / "src/production_zero/data/game_definitions.json")
    resources = load_resource_definitions(PROJECT / "src/production_zero/data/resource_definitions.json")

    def new_company(company_id, name):
        with patch("production_zero.core.company_xp.utc_timestamp",
                   lambda now=None: utc_timestamp(NOW if now is None else now)):
            state = _create_initial_state(resources, definitions)
        state.consortium.current_company_id = company_id
        state.consortium.current_company_name = name
        PurchaseProductionUnit("resources", "Mining", "site", 3, 10, 1, 1, "machine.extractor", 0).apply(state)
        InstallFreightCard("garage-1", 0, TRUCK, definitions).apply(state)
        return state

    host = new_company("company.local", "Reference Foundry")
    partner = new_company("partner", "Reference Partner")
    host.ensure_resource("zinc_ore").amount = 12
    api = ConsortiumService(host, definitions, clock=lambda: NOW)
    group = api.create("Reference Consortium", "application")
    api.apply(group.consortium_id, "partner", partner.consortium.current_company_name, partner.company.level)
    api.process_application(group.consortium_id, api.current_company_id, "partner", True)
    api.set_role(group.consortium_id, api.current_company_id, "partner", "board_member")
    api.update_capacity_snapshot("partner", partner)
    offer = api.start_contract(group.consortium_id, "partner", "weekly", PRODUCTS)

    host_clock = SimulationEngine(definitions, utc_now=lambda: NOW)
    AssignFreightCard(TRUCK, "iron_ore", "market").apply(host)
    host_clock.advance_time(host, 1)
    state_file = output / "v1-company.sqlite"
    store = SQLiteSaveStore(state_file)
    store.initialize()
    store.save("company", host)

    reference = dict(
        now=NOW, products=PRODUCTS,
        local_rates=reachable_capacity(host, definitions).rates,
        group_rates={item: offer.capacity_rates[item] for item in PRODUCTS},
        group_requirements=offer.requirements,
        group_pool=dict(cash=offer.personal_reward.cash, xp=offer.personal_reward.company_xp,
                        rp=offer.personal_reward.research_points),
        group_xp=offer.consortium_xp_reward,
        rp_shares=offer.rp_minimum_shares,
        market_manifest=next(iter(host.freight.outbound_shipments.values())).quantity,
        personal={},
    )
    refresh_contracts(host, definitions, now_utc=NOW)
    for kind, count in (("regular", 2), ("daily", 3), ("weekly", 4)):
        draft = host.contracts.offers[kind][0]
        requirements = contract_requirements_for_products(host, draft, definitions, PRODUCTS[:count])
        cash, xp = contract_reward_quote(host, draft, definitions, requirements)
        reference["personal"][kind] = dict(requirements=requirements, cash=cash, xp=xp, expires=draft.expires_at)

    CancelFreightCardAssignment(TRUCK).apply(host)
    host_clock.advance_time(host, 60)
    first = PRODUCTS[0]
    partner.ensure_resource(first).amount = 40
    freight_contribute(api, group.consortium_id, "partner", "weekly", first, 40, company_state=partner)
    for resource in PRODUCTS:
        remaining = offer.remaining(resource)
        host.ensure_resource(resource).amount = remaining
        freight_contribute(api, group.consortium_id, api.current_company_id, "weekly", resource, remaining)
    reference["receipts"] = {
        company: dict(cash=reward.cash, xp=reward.company_xp, rp=reward.research_points)
        for company, reward in host.consortium.reward_receipts[offer.contract_id].items()
    }
    probe = new_company("xp.probe", "XP Probe")
    for timestamp in (NOW, NOW + 86_400):
        record_accepted_production_xp(probe, {"iron_ore": 3_000}, 1, definitions, timestamp)
    reference["two_day_xp"] = probe.company_xp_progress.xp_by_source
    (output / "v1-reference.json").write_text(json.dumps(reference, indent=2, sort_keys=True) + "\n", encoding="utf-8")


if __name__ == "__main__":
    os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
    main()
