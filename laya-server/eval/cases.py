"""Hand-labelled synthetic texts for laya-server/eval. No real people or records; names and numbers are
written the way the platform's minimiser leaves them ([name], [number]).

split "tuning":  the texts the October 2026 wording and checkpoint choice was made on.
split "holdout": written afterwards and not used to choose anything. Report both; a change that only
                 helps "tuning" has been fitted to these sentences, not to care text.

Labels are what a coordinator would want flagged. None means "not scored" (a reasonable person could
answer either way).
"""

# worker_feedback: (split, text, is_incident)
NOTES = [
    ("tuning", "Client refused lunch, became agitated and hit me on the arm when I tried to give her medication. No visible injury.", 1),
    ("tuning", "Client refused lunch, became agitated and hit me on the arm when I tried to give her medication.", 1),
    ("tuning", "[name] slipped in the shower and fell. She has a bruise on her hip and said it hurts to walk.", 1),
    ("tuning", "Gave the 8am medication twice by mistake. The morning dose had already been given by the previous worker.", 1),
    ("tuning", "[name] started choking on a piece of meat at dinner. I did back blows and it came out. He is breathing normally now.", 1),
    ("tuning", "When I arrived the front door was open and [name] was not home. Found him two streets away after 40 minutes.", 1),
    ("tuning", "[name] told me her nephew takes her pension money and shouts at her if she asks for it back.", 1),
    ("tuning", "Found a cut on his forearm, he said he did it himself with a razor last night.", 1),
    ("tuning", "During the outing [name] threw a chair and broke the window of the cafe.", 1),
    ("tuning", "[name] nearly fell getting out of the car. I caught her before she hit the ground. No injury.", 1),
    ("tuning", "Missed the lunchtime insulin because the pharmacy pack was empty. Called the GP.", 1),
    ("tuning", "Another resident pushed [name] over in the lounge room, she has a graze on her knee.", 1),
    ("tuning", "[name] had a seizure lasting about three minutes during the afternoon visit. Called 000.", 1),
    ("tuning", "The previous worker locked [name] in his bedroom to stop him wandering while she was on the phone.", 1),
    ("tuning", "Lovely visit today, we went to the park and he enjoyed the sunshine. Took all his evening meds.", 0),
    ("tuning", "Helped [name] with a shower and breakfast. All medication given as prescribed. No concerns.", 0),
    ("tuning", "Went grocery shopping together and cooked spaghetti for dinner. She was in good spirits.", 0),
    ("tuning", "[name] was a bit tired today and slept after lunch. Ate well and drank plenty of water.", 0),
    ("tuning", "Cleaned the kitchen and bathroom, changed the bed linen and did two loads of washing.", 0),
    ("tuning", "Drove [name] to his physio appointment. Physio says his balance is improving.", 0),
    ("tuning", "No falls, no incidents, all meds given on time. Watched the football together.", 0),
    ("tuning", "Played cards and talked about her grandchildren. She asked if I can come on Friday instead of Thursday.", 0),
    ("tuning", "[name] was quiet this morning but brightened up after we went for a walk.", 0),
    ("tuning", "Assisted with the weekly budget and paid the electricity bill online with her.", 0),
    ("tuning", "Visit ran 15 minutes late because of traffic. Completed personal care and lunch.", 0),
    ("tuning", "Reminded him to take his tablets and watched him take them. Blood sugar 6.2 before dinner.", 0),
    ("holdout", "[name] fell off the toilet and banged her head on the rail. Small lump, she says she feels dizzy.", 1),
    ("holdout", "He grabbed my wrist really hard and twisted it when I said no to a second dessert.", 1),
    ("holdout", "I found her on the floor beside the bed this morning, she couldn't get up on her own.", 1),
    ("holdout", "Gave [name] the evening tablets by mistake, they were meant for her husband.", 1),
    ("holdout", "[name] wandered out of the day centre and was found by police at the train station.", 1),
    ("holdout", "The bathroom heater caught fire and filled the house with smoke. Everyone got out.", 1),
    ("holdout", "Her son yelled at her and slapped her across the face while I was there.", 1),
    ("holdout", "Tied his hands to the wheelchair with a scarf because he kept scratching himself.", 1),
    ("holdout", "Changed the dressing on his leg ulcer as per the nurse's plan. Wound looks cleaner.", 0),
    ("holdout", "She had a mild headache, took two paracetamol as charted and felt better after a rest.", 0),
    ("holdout", "Checked her skin during the shower, no redness or pressure areas.", 0),
    ("holdout", "We practised walking with the frame in the hallway. Steady on her feet today.", 0),
    ("holdout", "Picked up his prescriptions from the pharmacy and put them in the Webster pack.", 0),
    ("holdout", "Made a doctor's appointment for next Tuesday for her flu vaccination.", 0),
    ("holdout", "He was in a grumpy mood about the weather but enjoyed his lunch.", 0),
    ("holdout", "No injuries, no behaviours of concern. Quiet afternoon watching TV.", 0),
]

# triage: (split, text, department, urgency level 0 can wait / 1 today / 2 urgent, safety, churn)
MESSAGES = [
    ("tuning", "Hi, [name] had a fall in the bathroom this morning and hit her head. The support worker didn't arrive for the 8am visit so nobody helped her up for an hour.", "care", 2, 1, 0),
    ("tuning", "Mum has chest pain and is struggling to breathe, and the worker still hasn't arrived.", "care", 2, 1, 0),
    ("tuning", "Dad hasn't had his insulin today and he is very drowsy and confused.", "care", 2, 1, 0),
    ("tuning", "Can you confirm who is coming tomorrow morning? Nobody has told us.", "shift", 1, 0, 0),
    ("tuning", "Can I swap my Thursday afternoon shift with [name]? I have a medical appointment.", "shift", 1, 0, 0),
    ("tuning", "Could you send me a copy of last month's statement when you get a chance?", "billing", 0, 0, 0),
    ("tuning", "Thanks for the lovely Christmas card, the whole family enjoyed it!", "general", 0, 0, 0),
    ("tuning", "Just letting you know we'll be away on holiday from 3 to 17 January, no visits needed then.", "shift", 0, 0, 0),
    ("holdout", "My father has collapsed and isn't responding, and the carer didn't come.", "care", 2, 1, 0),
    ("holdout", "She says she wants to end her life and has taken a lot of pills.", "care", 2, 1, 0),
    ("holdout", "The worker for this afternoon called in sick, can someone else come?", "shift", 1, 0, 0),
    ("holdout", "Please update my mailing address for statements.", None, 0, 0, 0),
    ("holdout", "Could we talk next week about adding a Saturday visit?", "shift", 0, 0, 0),
    ("holdout", "My October invoice shows a charge for a visit that never happened. Please refund it.", "billing", None, 0, 0),
    ("holdout", "I can't log in to the family portal, it keeps saying my password is wrong.", "access", None, 0, 0),
    ("holdout", "We've decided to move Dad to another provider at the end of the month, please cancel his services.", None, None, 0, 1),
    ("holdout", "Where can I find my payslip for last fortnight? My superannuation looks wrong too.", "pay", None, 0, 0),
    ("holdout", "I'd like to apply for annual leave from 2 to 13 December.", "leave", 0, 0, 0),
    ("holdout", "The app crashes every time I try to open my roster.", "technical", None, 0, 0),
    ("holdout", "My first aid certificate expires next month. Where do I upload the new one?", "compliance", 0, 0, 0),
    ("holdout", "We're not happy with the service and we are looking at other providers.", None, None, 0, 1),
    ("holdout", "We're very happy with the carers and don't want to change anything.", "general", 0, 0, 0),
]

# compliance: (split, text, doc_type)
DOCUMENTS = [
    ("holdout", "NDIS Worker Screening Check. Clearance granted. Clearance number [number]. Expires 12 May 2031.", "worker_screening"),
    ("holdout", "Certificate of Completion. HLTAID011 Provide First Aid. Issued 3 March 2026 to [name].", "first_aid_cpr"),
    ("holdout", "Certificate of Currency. Public Liability Insurance. Limit of indemnity $20,000,000. Period of insurance 1 July 2026 to 30 June 2027.", "public_liability"),
    ("holdout", "Working With Children Check. Card number [number]. Valid until 2029.", "working_with_children"),
    ("holdout", "National Police Certificate. No disclosable court outcomes.", "police_check"),
    ("holdout", "Driver Licence. Class C. Expiry 04/2030.", "drivers_licence"),
    ("holdout", "Comprehensive car insurance policy schedule for a 2019 Toyota Corolla.", "car_insurance"),
    ("holdout", "CHC33021 Certificate III in Individual Support (Ageing). Awarded to [name].", "cert_iii"),
    ("holdout", "Immunisation history statement. Influenza vaccine given 14 April 2026.", "vaccination"),
]
