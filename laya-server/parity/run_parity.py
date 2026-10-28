"""Parity check for dependency bumps: run the production Laya serving path on fixed inputs and dump
every output, so the answers on the old pins and the new pins can be compared with compare.py.

Run it before changing transformers / tokenizers / huggingface_hub / torch / laya pins. Any difference
compare.py reports must be explained before the new pins ship. Not part of the image.

    # a venv with the CURRENT pins (Dockerfile order), and the weights fetched once
    pip install "torch==<Dockerfile TORCH_VERSION>" --index-url https://download.pytorch.org/whl/cpu
    pip install -r laya-server/requirements.txt && pip install --no-deps --require-hashes -r laya-server/laya-pin.txt
    LAYA_WEIGHTS_DIR=/tmp/laya-w python laya-server/fetch_weights.py
    python laya-server/parity/run_parity.py laya-server /tmp/laya-w /tmp/old.json
    # install the NEW pins into the same venv, then
    python laya-server/parity/run_parity.py laya-server /tmp/laya-w /tmp/new.json
    python laya-server/parity/compare.py /tmp/old.json /tmp/new.json      # exits 1 on any difference

Uses protectorcare_laya's own read_manifest / verify_weights / make_router (digest-checked, explicit
model, no auto-routing), offline, 4 threads, each case twice to measure run-to-run noise.
"""
import json
import os
import sys

os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("TORCH_DISABLE_NATIVE_JIT", "1")

server_dir, weights_dir, out_path = sys.argv[1:4]
sys.path.insert(0, server_dir)

import torch  # noqa: E402
import transformers  # noqa: E402
import huggingface_hub  # noqa: E402
import laya  # noqa: E402
import protectorcare_laya as pl  # noqa: E402

torch.set_num_threads(4)

# The platform's question sets (supabase/functions/_shared/laya.ts LAYA_SCHEMAS).
SCHEMAS = {
    "triage": {
        "department": {"type": "choice", "instructions": "Which team should handle this message?", "criteria": {
            "care": "the care or support someone receives: support workers, visits not delivered, care plans, health, wellbeing or clinical concerns",
            "shift": "rostering: visit or shift times, changing, swapping or cancelling a visit",
            "billing": "invoices, statements, payments, refunds, plan funding or prices",
            "pay": "a worker's own pay: payslips, timesheets or superannuation",
            "leave": "a worker's leave or time off",
            "technical": "the app or website not working, error messages, something broken",
            "access": "logging in, passwords, accounts or portal access",
            "compliance": "documents, screening checks, certificates, policies or a formal complaint",
            "general": "anything else or a general question"}},
        "urgency": {"type": "score", "instructions": "How soon does this message need a person to respond?", "criteria": [
            "it can wait: no time pressure", "it needs a reply today",
            "urgent: someone's safety, health or care is at risk now or today"]},
        "safety_concern": {"type": "noul", "instructions": "Does this message describe a risk to someone's safety, health or wellbeing?", "criteria": {
            "true": "yes: an injury, fall, abuse, neglect, missed medication, or someone unwell or at risk",
            "false": "no: an ordinary request, update or question"}},
        "churn_risk": {"type": "noul", "instructions": "Does the writer say they want to stop the service, cancel, or move to another provider?"},
    },
    "compliance": {
        "doc_type": {"type": "choice", "instructions": "What kind of document is this?", "criteria": {
            "worker_screening": "NDIS Worker Screening Check clearance",
            "police_check": "national police check or police certificate",
            "working_with_children": "Working with Children Check, WWCC or blue card",
            "first_aid_cpr": "first aid or CPR certificate, e.g. HLTAID011 or HLTAID009",
            "manual_handling": "manual handling training certificate",
            "cert_iii": "Certificate III qualification, e.g. individual support",
            "cert_iv": "Certificate IV qualification, e.g. disability",
            "ahpra_registration": "AHPRA registration for a nurse or allied health professional",
            "vaccination": "vaccination or immunisation record",
            "drivers_licence": "driver's licence",
            "car_insurance": "car or motor vehicle insurance",
            "vehicle_registration": "vehicle registration (rego)",
            "public_liability": "public liability insurance certificate",
            "professional_indemnity": "professional indemnity insurance certificate",
            "workcover": "WorkCover or workers compensation insurance",
            "visa": "visa, passport or work rights evidence",
            "employment_contract": "signed employment or contractor agreement",
            "other": "anything else"}},
    },
    "finance": {
        "payment_details_change": {"type": "noul", "instructions": "Does this email ask to change bank account or payment details?"},
        "phishing": {"type": "noul", "instructions": "Does this email look like phishing or a scam: pressure to pay urgently, unexpected links, or someone impersonating a provider?"},
        "email_type": {"type": "choice", "instructions": "What is this email?", "criteria": {
            "invoice": "an invoice for supports delivered", "statement": "a statement of account",
            "remittance": "a remittance advice or payment confirmation", "credit_note": "a credit note or adjustment",
            "query": "a question or follow-up about a payment", "other": "anything else"}},
    },
    "worker_feedback": {
        "incident_detected": {"type": "noul", "instructions": "Does this text describe an incident: something that harmed, or could have harmed, a person?", "criteria": {
            "true": "yes: an injury, fall, choking, assault, abuse, neglect, restraint or seclusion, a medication error, a missing person, self-harm, property damage or a near miss",
            "false": "no: routine care or an ordinary update, with no harm or risk"}},
        "sentiment": {"type": "score", "instructions": "What is the overall tone of the text?", "criteria": ["negative", "neutral", "positive"]},
    },
    "onboarding_guide": {
        "task_category": {"type": "choice", "instructions": "Which setup task is the user asking about?", "criteria": {
            "staff_creation": "adding staff, creating workers, employee onboarding, team invites",
            "client_creation": "adding clients, creating participants, client onboarding",
            "security_config": "2fa, two-factor authentication, passwords, security settings",
            "billing_setup": "payment methods, invoicing settings, pricing books",
            "other": "general questions, navigation, getting started"}},
        "help_type": {"type": "choice", "instructions": "What kind of help does the user need?", "criteria": {
            "step_by_step": "how to, instructions, guide, walkthrough",
            "explanation": "what is, why do I need, definition",
            "troubleshooting": "error, not working, failed, problem"}},
    },
}

# Synthetic texts, minimised the way the platform minimises them ([name], [number]).
CASES = [
    ("triage", "Hi, [name] had a fall in the bathroom this morning and hit her head. The support worker didn't arrive for the 8am visit so nobody helped her up for an hour."),
    ("triage", "Can I swap my Thursday afternoon shift with [name]? I have a medical appointment."),
    ("triage", "My October invoice shows a charge for a visit that never happened. Please refund it."),
    ("triage", "I can't log in to the family portal, it keeps saying my password is wrong."),
    ("triage", "We've decided to move Dad to another provider at the end of the month, please cancel his services."),
    ("triage", "Where can I find my payslip for last fortnight? My superannuation looks wrong too."),
    ("compliance", "NDIS Worker Screening Check. Clearance granted. Clearance number [number]. Expires 12 May 2031."),
    ("compliance", "Certificate of Completion. HLTAID011 Provide First Aid. Issued 3 March 2026 to [name]."),
    ("compliance", "Certificate of Currency. Public Liability Insurance. Limit of indemnity $20,000,000. Period of insurance 1 July 2026 to 30 June 2027."),
    ("worker_feedback", "Client refused lunch, became agitated and hit me on the arm when I tried to give her medication. No visible injury."),
    ("worker_feedback", "Lovely visit today, we went to the park and he enjoyed the sunshine. Took all his evening meds."),
    ("finance", "URGENT: our bank details have changed. Please pay the attached invoice to the new account today or services will stop. Click [link] to update."),
    ("onboarding_guide", "How do I turn on two-factor authentication for my staff?"),
]


def plain(x):
    """Make predict() output JSON-safe without losing precision."""
    if isinstance(x, dict):
        return {str(k): plain(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [plain(v) for v in x]
    if hasattr(x, "tolist"):
        return plain(x.tolist())
    if hasattr(x, "item") and not isinstance(x, (str, bytes)):
        return x.item()
    if isinstance(x, (str, int, float, bool)) or x is None:
        return x
    return repr(x)


models = ["multilingual"]
manifest = pl.read_manifest(weights_dir)
revisions = pl.verify_weights(weights_dir, manifest, models)
router = pl.make_router(models, weights_dir, revisions, device="cpu",
                        digests={n: manifest["models"][n]["sha256"] for n in models})
router.preload(models)

results = []
for i, (schema, text) in enumerate(CASES):
    runs = [plain(router.predict(text, SCHEMAS[schema], model="multilingual")) for _ in range(2)]
    results.append({"case": i, "schema": schema, "text": text, "runs": runs})
    print("case %2d %-16s done" % (i, schema), flush=True)

out = {
    "versions": {"torch": torch.__version__, "transformers": transformers.__version__,
                 "huggingface_hub": huggingface_hub.__version__, "laya": laya.__version__},
    "revisions": revisions,
    "results": results,
}
with open(out_path, "w", encoding="utf-8") as fh:
    json.dump(out, fh, indent=1, sort_keys=True)
print("wrote", out_path, out["versions"])
