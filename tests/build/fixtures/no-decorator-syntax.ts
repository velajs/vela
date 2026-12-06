// No decorator syntax: decorators are called as functions, as Vela's own
// packages are written. This compiles under any TypeScript or JavaScript build.
import { Controller, Get, Inject, Injectable, InjectionToken, Module, Param } from '@velajs/vela';
import { serve } from './serve';

const GREETING = new InjectionToken<string>('greeting');

class Greeter {
  constructor(private readonly word: string) {}
  greet(name: string): string {
    return `${this.word}, ${name}`;
  }
}
Injectable()(Greeter);
Inject(GREETING)(Greeter, undefined, 0);

class HelloController {
  constructor(private readonly greeter: Greeter) {}
  hello(name: string) {
    return { message: this.greeter.greet(name) };
  }
}
Controller('/hello')(HelloController);
Inject(Greeter)(HelloController, undefined, 0);
Param('name')(HelloController.prototype, 'hello', 0);
Get('/:name')(
  HelloController.prototype,
  'hello',
  Object.getOwnPropertyDescriptor(HelloController.prototype, 'hello')!,
);

class AppModule {}
Module({
  controllers: [HelloController],
  providers: [Greeter, { provide: GREETING, useValue: 'Hello' }],
})(AppModule);

export default serve(AppModule);
