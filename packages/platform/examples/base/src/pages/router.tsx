import { Navbar } from "@/components/Navbar";
import { inter } from "@/lib/fonts";

export default function Router(props: { calUsername: string; calEmail: string }) {
  return (
    <main className={`flex ${inter.className} dark flex flex-col text-default`}>
      <Navbar username={props.calUsername} />
      <div>
        <h1 className="mx-8 my-4 font-bold text-2xl">This is the router atom</h1>
      </div>
    </main>
  );
}
