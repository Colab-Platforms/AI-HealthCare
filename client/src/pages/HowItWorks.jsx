import { lazy, Suspense, useRef } from "react";
import AutoRiseHeadings from "../components/AutoRiseHeadings";
import SEO from "../hooks/useSEO";
import Hero from "../components/how-it-works/Hero";
import Steps from "../components/how-it-works/Steps";
import CTA from "../components/how-it-works/CTA";
import UpdatedNavbar from "../components/landing/landing-components/UpdatedNavbar";

const UpdatedFooter = lazy(
  () => import("../components/landing/landing-components/UpdatedFooter"),
);

const HowItWorks = () => {
  const root = useRef(null);
  return (
    <section ref={root} className="bg-landing-light-bg text-landing-text font-landing-body">
      <AutoRiseHeadings rootRef={root} />
      <SEO pageName="howItWorks" />
      <UpdatedNavbar />
      <Hero />
      <Suspense fallback={<div className="h-20" />}>
        <Steps />
        <CTA />
        <UpdatedFooter />
      </Suspense>
    </section>
  );
};

export default HowItWorks;
