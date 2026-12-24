// Synthetic paise for the isolated console and loopback database tests only.
export const quotePrices = {
  merchantApproved: false,
  rateCard: {
    version: "fixture-v1",
    currency: "INR",
    plans: {
      Starter: { monthlyPaise: 100001, providerPlanId: "fixture_starter" },
      Pro: { monthlyPaise: 400002, providerPlanId: "fixture_pro" },
    },
    extensionPaise: { 100: 15000, 500: 60000, 2000: 210000 },
    methods: [{ name: "enabled-cards", maximumRenewalPaise: 500000 }],
  },
};
