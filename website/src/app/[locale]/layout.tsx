import { Banner } from "nextra/components";
import { getPageMap } from "nextra/page-map";
import { Layout, Navbar, ThemeSwitch } from "nextra-theme-docs";
import { Logo } from "~/components/shared/logo";
import { SiteFooter } from "~/components/shared/site-footer";
import { githubConfig, bannerConfig } from "~/lib/site-info";

type LayoutProps = {
  children: React.ReactNode;
  params: Promise<{
    locale: string;
  }>;
};

export default async function LocaleLayout({ children, params }: LayoutProps) {
  const { locale } = await params;
  const pageMap = await getPageMap(`/${locale}`);

  return (
    <>
      <Layout
        pageMap={pageMap}
        docsRepositoryBase={githubConfig.docsBase}
        editLink="Edit this page on GitHub"
        sidebar={{
          defaultMenuCollapseLevel: 1,
          toggleButton: true,
        }}
        toc={{
          backToTop: true,
        }}
        feedback={{
          content: "Question? Give us feedback →",
          labels: "feedback,documentation",
          link: githubConfig.issuesUrl,
        }}
        navbar={
          <Navbar
            logo={<Logo height={32} width={32} />}
            logoLink={`/${locale}`}
            projectLink={githubConfig.url}
          >
            <ThemeSwitch className="x:ml-2" />
          </Navbar>
        }
        footer={<SiteFooter />}
        banner={
          <Banner storageKey={bannerConfig.storageKey}>
            <span>
              {bannerConfig.text}{" "}
              <a
                href={githubConfig.url}
                target="_blank"
                rel="noopener noreferrer"
                className="x:underline x:underline-offset-2"
              >
                {bannerConfig.linkText}
              </a>
            </span>
          </Banner>
        }
      >
        {children}
      </Layout>
    </>
  );
}
