import Link from "next/link";
import { poppins } from "@/lib/fonts";

export function Navbar({ username }: { username?: string }) {
  return (
    <nav
      aria-label={username ? `Navigation for ${username}` : "Navigation"}
      className="flex h-[75px] w-full items-center justify-between bg-black px-14 py-3 text-white">
      <div className={`flex h-full items-center text-lg ${poppins.className}`}>
        <Link href="/">
          <h1 className="bg-linear-to-r from-[#8A2387] via-[#E94057] to-[#F27121] bg-clip-text font-bold text-2xl text-transparent">
            CalSync
          </h1>
        </Link>
      </div>
      <div className={`${poppins.className}`}>
        <ul className="flex gap-x-7">
          <li>
            <Link href="/calendar-view">Week View</Link>
          </li>
          <li>
            <Link href="/calendars">Calendar</Link>
          </li>
          <li>
            <Link href="/availability">Availability</Link>
          </li>
          <li>
            <Link href="/troubleshooter">Troubleshooter</Link>
          </li>
          <li>
            <Link href="/event-types">EventTypes</Link>
          </li>
          <li>
            <Link href="/booking">Book Me</Link>
          </li>
          <li>
            <Link href="/bookings">My Bookings</Link>
          </li>
          <li>
            <Link href="/embed">Embed</Link>
          </li>

          <li>
            <Link href="/conferencing-apps">Conferencing Apps</Link>
          </li>
        </ul>
      </div>
    </nav>
  );
}
